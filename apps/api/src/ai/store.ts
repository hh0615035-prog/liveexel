import { createAiRepository, type AiRepository, type Database } from '@livetables/server-core';

/**
 * Everything the AI gateway and its routes need from the database (P45): the workspace's AI
 * settings, the member's own token usage and the service's daily total. Tests use an in-memory
 * stand-in with the same rules.
 */
export type AiStore = Pick<
  AiRepository,
  'getAiSettings' | 'setAiSettings' | 'getAiUsage' | 'recordAiUsage' | 'serviceAiTokens'
>;

export const createPostgresAiStore = (db: Database): AiStore => {
  const ai = createAiRepository(db);
  return {
    getAiSettings: ai.getAiSettings,
    setAiSettings: ai.setAiSettings,
    getAiUsage: ai.getAiUsage,
    recordAiUsage: ai.recordAiUsage,
    serviceAiTokens: ai.serviceAiTokens,
  };
};
