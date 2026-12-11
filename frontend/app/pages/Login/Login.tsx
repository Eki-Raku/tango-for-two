import { SceneCutProvider } from "~/components/transition/SceneCut";
import { OpeningEnvelope } from "~/features/auth/OpeningEnvelope";

/** 登录入口：与开屏同一张信封，直接背面（登录/注册表单）朝上。 */
export default function LoginPage() {
  return <SceneCutProvider><OpeningEnvelope initialFace="back" /></SceneCutProvider>;
}
