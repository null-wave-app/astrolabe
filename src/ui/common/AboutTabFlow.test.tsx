// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AboutTab } from "./AboutTab";
import { tr } from "../../lib/i18n";
import pkg from "../../../package.json";

it("loads bundled license text and filters third-party packages offline", async () => {
  Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT:true});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(<AboutTab />);
    });
    expect(host.textContent).toContain(pkg.version);
    expect(pkg.license).toBe("MIT");
    expect(host.textContent).toContain("MIT License");
    expect(host.textContent).toContain("Permission is hereby granted, free of charge");
    expect(host.textContent).toContain("Copyright (c) 2026 NullWave");
    await vi.waitFor(() => expect(host.querySelectorAll("details").length).toBeGreaterThan(100), {timeout:5000});
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const filter = async (s: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, s);
      search.dispatchEvent(new Event("input", {bubbles:true}));
    });
    await filter("cargo: ovba@");
    expect(host.querySelectorAll("details")).toHaveLength(2);
    const item = host.querySelectorAll("details")[1];
    await act(async () => { item.open = true; item.dispatchEvent(new Event("toggle")); });
    expect(item.textContent).toContain("Tim Weis");
    await filter("npm: monaco-editor@");
    expect(host.textContent).toContain("monaco-editor@");
    await filter("not-a-real-package-99999");
    expect(host.textContent).toContain(tr("aboutTab.noPackagesFound"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}, 10000);
