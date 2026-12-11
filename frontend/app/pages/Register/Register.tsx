import { SceneCutProvider } from "~/components/transition/SceneCut";
import { OpeningEnvelope } from "~/features/auth/OpeningEnvelope";

export default function RegisterPage() {
  return <SceneCutProvider><OpeningEnvelope initialFace="back" initialIntent="register" /></SceneCutProvider>;
}
