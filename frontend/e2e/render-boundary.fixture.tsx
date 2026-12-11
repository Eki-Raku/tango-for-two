import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "../app/components/ErrorBoundary";

function Page({ fails }: { fails: boolean }) {
  if (fails) throw new Error("合成页面渲染失败");
  return <span>页面正文</span>;
}

const container = document.getElementById("root")!;
const root = createRoot(container);
for (let scenario = 0; scenario < 64; scenario++) {
  let expectedFailure = false;
  let previousRoute = "";
  for (let step = 0; step < 3; step++) {
    const action = (scenario >> (step * 2)) & 3;
    const route = action < 2 ? "chat" : "memory";
    const fails = (action & 1) === 1;
    expectedFailure = fails || (route === previousRoute && expectedFailure);
    previousRoute = route;
    flushSync(() => root.render(
      <ErrorBoundary key={scenario} resetKey={route} fallback={<span>页面读取失败</span>}>
        <Page fails={fails} />
      </ErrorBoundary>
    ));
    const expected = expectedFailure ? "页面读取失败" : "页面正文";
    if (container.textContent !== expected) throw new Error(`场景 ${scenario} 第 ${step + 1} 步应显示 ${expected}`);
  }
}
root.unmount();
container.textContent = "64 种页面切换顺序通过";
