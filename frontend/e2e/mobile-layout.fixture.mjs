// 只用于手机布局验收的合成 HTTP 数据；复用 /chat 连接验收的端点集合，且不制造失败。
import { createChatRetryFixture } from "./chat-connection-retry.fixture.mjs";

export { accountId, lineage, roleId, roleName } from "./chat-connection-retry.fixture.mjs";

export function createMobileFixture() {
  return createChatRetryFixture({ failProfile: false });
}
