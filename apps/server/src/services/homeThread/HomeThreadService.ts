/**
 * HomeThreadService — every agent's one home thread.
 *
 * A home thread is an ordinary thread of kind 'home' that belongs to one
 * agent (`threads.home_agent_id`, unique). It is created with the agent, in
 * the same transaction, and deleted only with it. Its participants are the
 * agent and every local user; each one's read cursor is its
 * `thread_participants.last_read_at`. Subagent helpers, the ghost agent and
 * deleted agents have none.
 *
 * It is flat (never in a project), takes no slot in any thread list, and is
 * left out of lists, search and embedding (`threads/visibility.ts`): it is
 * reached through its agent's page.
 */

import { getDb } from '@snaglet/db';
import type { DbQueryable } from '@snaglet/db/db';
import { ThreadParticipants } from '@snaglet/db/tables/thread_participants';
import { Threads, type ThreadRow } from '@snaglet/db/tables/threads';
import { generateId } from '@snaglet/shared/utils';

/** An agent's home thread as one user sees it (`GET /agents/:id/home-thread`). */
export interface HomeThreadSummary {
  id: string;
  title: string;
  agentId: string;
  /** Messages in the thread from anyone but the user, newer than the user's read cursor. */
  unread: number;
  lastMessageAt: string | null;
}

/**
 * Create the agent's home thread inside the caller's transaction (agent
 * create), titled with the agent's name, with the agent and every local user
 * as participants.
 */
async function createForAgent(
  agent: { id: string; name: string },
  tx: DbQueryable
): Promise<ThreadRow> {
  const thread = await Threads.create(
    {
      id: generateId('thread'),
      title: agent.name,
      kind: 'home',
      homeAgentId: agent.id,
      dispatchMode: 'mentioned',
    },
    tx
  );
  await ThreadParticipants.addParticipant({ threadId: thread.id, agentId: agent.id }, tx);
  const { rows: users } = await tx.query<{ id: string }>(`SELECT id FROM public.users ORDER BY id`);
  for (const user of users) {
    await ThreadParticipants.addUserParticipant({ threadId: thread.id, userId: user.id }, tx);
  }
  return thread;
}

/** The agent's home thread with `userId`'s unread count, or null when the agent has none. */
async function getForAgent(agentId: string, userId: string): Promise<HomeThreadSummary | null> {
  const { rows } = await getDb().query<HomeThreadSummary>(
    `SELECT t.id,
            COALESCE(t.title, '') AS title,
            t.home_agent_id AS "agentId",
            t.last_message_at AS "lastMessageAt",
            (SELECT count(*)::int
               FROM public.messages m
              WHERE m.thread_id = t.id
                AND m.message_type IN ('message', 'question')
                AND (m.agent_id IS NOT NULL OR m.user_id IS NOT NULL)
                AND m.user_id IS DISTINCT FROM $2
                AND m.created_at > COALESCE(
                      (SELECT tp.last_read_at
                         FROM public.thread_participants tp
                         JOIN public.members me ON me.id = tp.member_id
                        WHERE tp.thread_id = t.id AND me.user_id = $2),
                      '-infinity'::timestamptz)
            ) AS unread
       FROM public.threads t
      WHERE t.home_agent_id = $1`,
    [agentId, userId]
  );
  return rows[0] ?? null;
}

export const HomeThreadService = { createForAgent, getForAgent } as const;
