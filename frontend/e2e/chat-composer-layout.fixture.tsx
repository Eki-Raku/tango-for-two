import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";

import { ChatComposer } from "~/components/chat/ChatComposer";
import { AccessProvider } from "~/features/access/AccessProvider";
import { AppConfigProvider } from "~/hooks/useAppConfig";
import { setStoredAuthTokens } from "~/lib/auth-tokens";
import { loadRuntimeConfig } from "~/lib/runtime-config";
import { useAuthStore } from "~/stores/authStore";
import "~/app.css";

window.fetch = async (input) => {
  const { pathname } = new URL(String(input), location.origin);
  if (pathname === "/t2-config.json") return Response.json({ backendPath: "https://synthetic.invalid" });
  if (pathname === "/api/access/me") return Response.json({ code: 200, data: { permissions: ["chat.stickers.view"], menus: [] } });
  throw new Error("Composer fixture does not make remote requests");
};
await loadRuntimeConfig();
setStoredAuthTokens({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh", sessionId: "composer-fixture" });
useAuthStore.setState({ user: { user_id: "composer-fixture" } as never });

function ComposerFixture() {
  const [value, setValue] = useState("");
  const [messageType, setMessageType] = useState<"text" | "action">("text");
  const [sceneMode, setSceneMode] = useState(false);

  return (
    <main className="relative h-screen bg-background p-3">
      <ChatComposer
        sceneMode={sceneMode}
        messageType={messageType}
        onMessageTypeChange={setMessageType}
        roleId={42}
        onSendSticker={async () => true}
        value={value}
        onChange={setValue}
        onSend={() => undefined}
        placeholder="输入长文本以验证自动高度"
      />
      <label><input type="checkbox" checked={sceneMode} onChange={event => setSceneMode(event.target.checked)} />场景模式夹具</label>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <AppConfigProvider sessionKey="composer-fixture">
      <AccessProvider><ComposerFixture /></AccessProvider>
    </AppConfigProvider>
  </MemoryRouter>,
);
