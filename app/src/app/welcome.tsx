import { useIsFocused } from "@/hooks/use-is-focused";
import { WelcomeScreen } from "@/components/welcome-screen";

export default function WelcomeRoute() {
  const isFocused = useIsFocused();
  return <WelcomeScreen isFocused={isFocused} />;
}
