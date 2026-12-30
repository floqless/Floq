import { copyText } from "@/lib/clipboard";
import { toast } from "@/components/ui/sonner";
import "./copy-code.css";

export function copyCode(event: React.MouseEvent<HTMLDivElement>) {
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || !button.hasAttribute("data-copy-code")) return;
  const code = button.nextElementSibling?.querySelector("code");
  if (!code) return;
  event.stopPropagation();
  void copyText(code.textContent ?? "").then(() => {
    button.textContent = "Copied!";
    window.setTimeout(() => { button.textContent = "Copy code"; }, 2000);
  }).catch(() => toast.error("Could not copy the code"));
}
