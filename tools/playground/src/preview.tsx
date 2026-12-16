import { SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import { SpecimenPlayer } from "@keel-kit/ui-web/catalog";
import { useEffect, useState } from "react";
import { Provider } from "./ui.tsx";

export interface Scene {
  name: string;
  patch: Record<string, unknown>;
  theme: string;
  phone: boolean;
  dark: boolean;
  revision: number;
}
function report(text: string) {
  window.parent.postMessage({ text }, location.origin);
}
export function Preview() {
  const [scene, set] = useState<Scene>();
  useEffect(() => {
    function receive(e: MessageEvent<Scene>) {
      if (e.source === window.parent && e.origin === location.origin) set(e.data);
    }
    window.addEventListener("message", receive);
    window.parent.postMessage({ ready: true }, location.origin);
    return () => window.removeEventListener("message", receive);
  }, []);
  const sample = SPECIMENS.find((s) => s.name === scene?.name);
  if (!sample || !scene) return null;
  return (
    <Provider {...scene} key={scene.name + scene.revision + scene.theme + scene.dark + scene.phone}>
      <SpecimenPlayer sample={sample} patch={scene.patch} report={report} />
    </Provider>
  );
}
