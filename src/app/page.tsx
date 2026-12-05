// Server entry page that gates the workbench behind session auth.
import { cookies } from "next/headers";
import LoginScreen from "@/components/LoginScreen";
import Workbench from "@/components/Workbench";
import { gatePassword, SESSION_COOKIE, verifyToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  const password = gatePassword();
  if (password) {
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!verifyToken(token, password)) return <LoginScreen />;
  }
  return <Workbench locked={Boolean(password)} />;
}
