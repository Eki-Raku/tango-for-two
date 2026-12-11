import { chatApi } from "./chat";
import { memoryApi } from "./memory";
import { relationshipApi, roleApi } from "./role";
import { systemApi } from "./system";

export const api = {
  fetchHistory: chatApi.fetchHistory,
  deleteFailedMessage: chatApi.deleteFailedMessage,
  syncMemory: memoryApi.sync,
  generateDiary: memoryApi.generateDiary,
  fetchRoles: roleApi.fetchList,
  saveRole: roleApi.save,
  deleteRole: roleApi.delete,
  fetchRelationshipPolicy: relationshipApi.fetchPolicy,
  getOnboardingReadiness: systemApi.getOnboardingReadiness,
  getOnboardingReadinessReport: systemApi.getOnboardingReadinessReport,
  fetchLocalConfig: systemApi.fetchLocalConfig,
  saveLocalConfig: systemApi.saveLocalConfig,

};
