/**
 * 用語エンジン（terms.ts）の表示設定を localStorage に永続化する軽量ヘルパ。
 * repoTabsPosition.ts / tabGroups.ts と同じ形（pure / framework-agnostic）。
 */

import type { TermCustomBase, TermLevel } from "./terms";

const LEVEL_KEY = "gitgui.termLevel";
const DEFAULT_LEVEL: TermLevel = "plain";

const CUSTOM_BASE_KEY = "gitgui.termCustomBase";
const DEFAULT_CUSTOM_BASE: TermCustomBase = "plain";

const CUSTOM_KEY = "gitgui.termCustom";

function isLevel(v: unknown): v is TermLevel {
  return v === "plain" || v === "git" || v === "custom";
}

function isCustomBase(v: unknown): v is TermCustomBase {
  return v === "plain" || v === "git";
}

export function getTermLevel(): TermLevel {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(LEVEL_KEY);
    if (isLevel(stored)) return stored;
  }
  return DEFAULT_LEVEL;
}

export function setTermLevel(level: TermLevel): TermLevel {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(LEVEL_KEY, level);
  }
  return level;
}

export function getTermCustomBase(): TermCustomBase {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(CUSTOM_BASE_KEY);
    if (isCustomBase(stored)) return stored;
  }
  return DEFAULT_CUSTOM_BASE;
}

export function setTermCustomBase(base: TermCustomBase): TermCustomBase {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(CUSTOM_BASE_KEY, base);
  }
  return base;
}

export function getTermCustom(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setTermCustom(custom: Record<string, string>): Record<string, string> {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
  }
  return custom;
}
