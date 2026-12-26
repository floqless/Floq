// The connection message of an app whose runtime is on this computer (fake desktop, API answered by Playwright).
import "./local-setup-tauri";
import ReactDOM from "react-dom/client";
import "@/index.css";
import { ConnectionToast } from "@/components/connection-toast";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProviderStatus } from "@/components/settings/use-provider-status";
import { RuntimeProvider, useRuntime } from "@/lib/runtime/store";

function Providers() {
  const { failed, status } = useProviderStatus();
  return <p>Providers: {failed ? "not checked" : status ? "checked" : "…"}</p>;
}

/** As in the app: the message exists only while someone is signed in. */
function SignedIn() {
  const { user, signOut } = useRuntime();
  return user ? <><ConnectionToast /><Providers /><button type="button" onClick={() => void signOut()}>Sign out</button></> : <p>First screen</p>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <RuntimeProvider>
      <SignedIn />
      <Toaster />
    </RuntimeProvider>
  </TooltipProvider>,
);
