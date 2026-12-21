import { useEffect, useState } from "react";

import { workspace } from "../../services";

/**
 * 汎用: 1 個の git config 値（文字列）を読み書きするフィールドの状態管理。
 * text / select / number(文字列として) はこれで共通化し、checkbox だけ呼び出し側で
 * 「変更＝即保存」にラップして使う。
 *
 * RepoSettingsModal（リポジトリ個別設定, global: false）と SettingsModal の Git タブ
 * （グローバル設定, global: true）の両方から使う共通フック。
 */
export interface UseConfigFieldOptions {
  global?: boolean;
  repoPath: string | null;
  open: boolean;
  onError: (e: unknown) => void;
}

export function useConfigField(key: string, opts: UseConfigFieldOptions) {
  const { global, repoPath, open, onError } = opts;
  const [value, setValue] = useState("");
  const [original, setOriginal] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!open || !repoPath) return;
    let cancelled = false;
    setLoading(true);
    workspace
      .getConfig(key, { global })
      .then((v) => {
        if (cancelled) return;
        setOriginal(v);
        setValue(v ?? "");
      })
      .catch((e) => {
        if (!cancelled) onError(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // repoPath/open が変わった時、または開き直した時にだけ再読込する。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repoPath, key, global]);

  const dirty = value !== (original ?? "");

  const save = async (overrideValue?: string) => {
    const v = overrideValue ?? value;
    setSaving(true);
    try {
      await workspace.setConfig(key, v, { global });
      setOriginal(v);
      setValue(v);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1500);
    } catch (e) {
      onError(e);
    } finally {
      setSaving(false);
    }
  };

  return { value, setValue, original, loading, saving, savedFlash, dirty, save };
}
