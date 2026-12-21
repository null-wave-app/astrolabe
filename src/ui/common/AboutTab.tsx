import packageJson from "../../../package.json";
// LICENSE is supplied at the repository root and bundled as plain text.
import appLicense from "../../../LICENSE?raw";
import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";

const GITHUB_URL = "https://github.com/null-wave-app/astrolabe";

export interface ThirdPartyNoticeSection {
  heading: string;
  packageName: string;
  text: string;
}

/**
 * Split the generated notices into readable H2 sections without interpreting
 * markdown as HTML. Package headings are normally `npm:` or `cargo:`, but
 * arbitrary H2 headings are retained as well so no notice is hidden.
 */
export function parseThirdPartyNotices(markdown: string): ThirdPartyNoticeSection[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections: ThirdPartyNoticeSection[] = [];
  let heading: string | undefined;
  let body: string[] = [];

  const flush = () => {
    if (!heading) return;
    const text = body.join("\n").trim();
    const packageMatch = /^(?:npm|cargo):\s*(.+)$/i.exec(heading);
    sections.push({
      heading,
      packageName: packageMatch?.[1]?.trim() || heading,
      text,
    });
  };

  let fence: string | undefined;
  for (const line of lines) {
    if (fence) {
      if (line === fence) fence = undefined;
      else body.push(line);
      continue;
    }
    if (/^~{3,}$/.test(line)) { fence = line; continue; }
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      flush();
      heading = match[1];
      body = [];
    } else if (heading) {
      body.push(line);
    }
  }
  flush();

  // Keep a useful raw view even when a hand-written notice file has no H2.
  if (sections.length === 0 && markdown.trim()) {
    sections.push({ heading: tr("aboutTab.otherNotices"), packageName: tr("aboutTab.otherNotices"), text: markdown.trim() });
  }
  return sections;
}

async function openGitHub() {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(GITHUB_URL);
  } catch {
    // The button is also usable in a browser/test environment where Tauri is unavailable.
    if (typeof window !== "undefined") window.open(GITHUB_URL, "_blank", "noopener,noreferrer");
  }
}

function NoticeDetails({ notice }: { notice: ThirdPartyNoticeSection }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={e => setExpanded(e.currentTarget.open)} className="border-b border-base-300 p-3 last:border-b-0">
      <summary className="cursor-pointer break-words font-mono text-xs font-semibold">{notice.heading}</summary>
      {expanded && <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{notice.text}</pre>}
    </details>
  );
}

export function AboutTab() {
  const [notices, setNotices] = useState<ThirdPartyNoticeSection[]>([]);
  const [noticeQuery, setNoticeQuery] = useState("");
  const [noticeState, setNoticeState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    void import("../../../THIRD_PARTY_NOTICES.md?raw")
      .then((module) => {
        if (!active) return;
        const text = typeof module.default === "string" ? module.default : "";
        setNotices(parseThirdPartyNotices(text));
        setNoticeState("ready");
      })
      .catch(() => {
        if (active) setNoticeState("error");
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredNotices = useMemo(() => {
    const query = noticeQuery.trim().toLocaleLowerCase();
    if (!query) return notices;
    return notices.filter((notice) => notice.heading.toLocaleLowerCase().includes(query) || notice.text.toLocaleLowerCase().includes(query));
  }, [noticeQuery, notices]);

  return (
    <div className="flex flex-col gap-4 py-2">
      <section aria-labelledby="about-astrolabe-heading" className="flex flex-col gap-2">
        <h2 id="about-astrolabe-heading" className="text-lg font-semibold">
          {tr("aboutTab.title")}
        </h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>{tr("aboutTab.version", packageJson.version)}</span>
          <button type="button" className="link link-primary" onClick={() => void openGitHub()}>
            {tr("aboutTab.github")}
          </button>
        </div>
        <p className="text-sm opacity-80">{tr("aboutTab.licenseSummary")}</p>
      </section>

      <details className="rounded-md border border-base-300">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{tr("aboutTab.appLicense")}</summary>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-base-300 bg-base-200 p-3 font-mono text-xs leading-relaxed" tabIndex={0}>
          {appLicense}
        </pre>
      </details>

      <section aria-labelledby="third-party-notices-heading" className="flex min-h-0 flex-col gap-2">
        <h2 id="third-party-notices-heading" className="text-sm font-semibold">
          {tr("aboutTab.thirdPartyNotices")}
        </h2>
        <label className="flex items-center gap-2">
          <span className="sr-only">{tr("aboutTab.searchPackages")}</span>
          <input
            type="search"
            className="input input-sm input-bordered w-full"
            placeholder={tr("aboutTab.searchPackages")}
            aria-label={tr("aboutTab.searchPackages")}
            value={noticeQuery}
            onChange={(event) => setNoticeQuery(event.target.value)}
          />
        </label>
        {noticeState === "loading" ? (
          <p className="text-xs opacity-60">{tr("aboutTab.loadingThirdParty")}</p>
        ) : noticeState === "error" ? (
          <p className="text-xs text-error">{tr("aboutTab.thirdPartyLoadFailed")}</p>
        ) : filteredNotices.length === 0 ? (
          <p className="text-xs opacity-60">{tr("aboutTab.noPackagesFound")}</p>
        ) : (
          <div key={noticeQuery} className="max-h-96 overflow-y-auto rounded-md border border-base-300" tabIndex={0}>
            {filteredNotices.map((notice) => (
              <NoticeDetails key={notice.heading} notice={notice} />
            ))}
          </div>
        )}
        {noticeState === "ready" && notices.length > 0 && (
          <p className="text-xs opacity-60">
            {tr("aboutTab.packageCount", filteredNotices.length, notices.length)}
          </p>
        )}
      </section>
    </div>
  );
}
