import {
  createAiChatRepository,
  createAiRepository,
  type AiChatRepository,
  type AiRepository,
  type Database,
} from '@livetables/server-core';

/**
 * Everything the AI gateway and its routes need from the database: the workspace's AI settings,
 * the member's own token usage and the service's daily total (P45), and the member's own
 * debugging chats per cell (P47). Tests use an in-memory stand-in with the same rules.
 */
export type AiStore = Pick<
  AiRepository,
  'getAiSettings' | 'setAiSettings' | 'getAiUsage' | 'recordAiUsage' | 'serviceAiTokens'
> &
  Pick<AiChatRepository, 'listCellChat' | 'appendCellChat' | 'deleteCellChat'>;

export const createPostgresAiStore = (db: Database): AiStore => {
  const ai = createAiRepository(db);
  const chat = createAiChatRepository(db);
  return {
    getAiSettings: ai.getAiSettings,
    setAiSettings: ai.setAiSettings,
    getAiUsage: ai.getAiUsage,
    recordAiUsage: ai.recordAiUsage,
    serviceAiTokens: ai.serviceAiTokens,
    listCellChat: chat.listCellChat,
    appendCellChat: chat.appendCellChat,
    deleteCellChat: chat.deleteCellChat,
  };
};
