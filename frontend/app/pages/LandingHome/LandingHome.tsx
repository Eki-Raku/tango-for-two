import { SceneCutProvider } from "~/components/transition/SceneCut";
import { OpeningEnvelope } from "~/features/auth/OpeningEnvelope";

/** 标题入口；已有会话可直接进入联络。 */
export default function LandingHome() {
  return <SceneCutProvider><OpeningEnvelope /></SceneCutProvider>;
}
