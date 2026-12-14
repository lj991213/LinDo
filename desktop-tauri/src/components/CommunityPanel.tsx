import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  fetchUserAccountPreferences,
  fetchUserBadges,
  updateUserProfileInfo,
} from "../lib/api";
import {
  optionLabels,
  type Channel,
  type CommunityRoute,
  type Options,
} from "../lib/communityTools";
import type { UserAccountPreferencesSnapshot } from "../lib/types";
import "./CommunityPanel.css";
import { MiniAppsPanel, WikiDirectory } from "./MiniAppsPanel";
import { ChatWorkspace, type ChatListState } from "./ChatWorkspace";

type Props = {
  route: CommunityRoute;
  username: string;
  channels: Channel[];
  chatList?: ChatListState;
  updates?: Record<number, number>;
  onClose: () => void;
  onSaved?: (profile: UserAccountPreferencesSnapshot) => void;
  onWeb: (url: string) => void;
  onVerify?: () => void;
  verifyNeeded?: boolean;
  lastVerifiedAtMs?: number | null;
};
const titles = { chat: "社区聊天", apps: "应用广场", wiki: "社区 Wiki", profile: "个人资料与站点偏好" };
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "操作未完成，请稍后重试");

export function CommunityPanel(props: Props) {
  if (props.route.page === "chat") {
    return <ChatWorkspace key={props.username} {...props} initial={props.route.channel} />;
  }
  if (props.route.page === "apps") {
    return <MiniAppsPanel key={props.username} username={props.username} onWeb={props.onWeb} onClose={props.onClose} />;
  }
  return <OtherPanel {...props} />;
}

function OtherPanel({ route, username, onClose, onSaved, onWeb }: Props) {
  const [busy, setBusy] = useState(false);
  const title = titles[route.page];
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    if (el.showModal) el.showModal();
    else el.open = true;
    return () => el.close?.();
  }, []);
  const web = {
    chat: "https://linux.do/chat",
    apps: "https://linux.do/apps",
    wiki: "https://wiki.linux.do/",
    profile: "https://linux.do/my/preferences",
  }[route.page];
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const close = () => {
    if (busy) return;
    if (dirty) {
      setConfirmClose(true);
      return;
    }
    onClose();
  };
  return createPortal(
    <dialog
      className="lindo-community"
      aria-label={title}
      aria-modal="true"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2>{title}</h2>
        <button onClick={() => onWeb(web)}>打开网页版</button>
        <button disabled={busy} onClick={close}>
          关闭
        </button>
      </header>
      {confirmClose && (
        <div className="community-actions" role="alert">
          <span>放弃尚未保存的内容？</span>
          <button onClick={() => setConfirmClose(false)}>继续编辑</button>
          <button disabled={busy} onClick={onClose}>
            放弃并关闭
          </button>
        </div>
      )}
      {route.page === "profile" && (
        <Preferences username={username} onSaved={onSaved} setBusy={setBusy} setDirty={setDirty} />
      )}
      {route.page === "wiki" && <WikiDirectory key={username} username={username} onWeb={onWeb} />}
    </dialog>,
    document.body,
  );
}

function Preferences({
  username,
  onSaved,
  setBusy,
  setDirty,
}: {
  onSaved: Props["onSaved"];
  username: string;
  setBusy: (v: boolean) => void;
  setDirty: (v: boolean) => void;
}) {
  const [original, init] = useState<UserAccountPreferencesSnapshot>();
  const [form, change] = useState<UserAccountPreferencesSnapshot>();
  const [badgeTitles, setBadgeTitles] = useState<string[]>([]);
  const [status, notify] = useState("正在读取资料…");
  const [saving, setSaving] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    fetchUserAccountPreferences(username)
      .then((value) => {
        if (active) {
          init(value);
          change(value);
          notify("");
        }
      })
      .catch((e) => {
        if (active) notify(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [username, revision]);
  // Only enrich a loaded editor, never wait for optional metadata to make it usable.
  const owner = original?.username;
  useEffect(() => {
    if (!owner || owner.toLowerCase() !== username.toLowerCase()) return;
    let active = true;
    fetchUserBadges(owner, true)
      .then(badges => {
        if (active) setBadgeTitles(badges.filter(b => b?.allow_title).map(b => String(b.name || "").trim()).filter(Boolean));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [owner, username]);
  const dirty = !!form && JSON.stringify(original) !== JSON.stringify(form);
  useEffect(() => setDirty(dirty), [dirty, setDirty]);
  if (!form || !original)
    return (
      <section>
        <p>{status}</p>
        {status !== "正在读取资料…" && (
          <button
            onClick={() => {
              notify("正在读取资料…");
              reload((n) => n + 1);
            }}
          >
            重新加载
          </button>
        )}
      </section>
    );
  async function save() {
    if (!form || !original || saving || !dirty) return;
    const params: Parameters<typeof updateUserProfileInfo>[1] = {};
    for (const key of ["displayName", "location", "website", "bioRaw", "title"] as const) {
      if (key === "bioRaw" && !original.canEditBio) continue;
      if (original[key] !== form[key]) params[key] = form[key];
    }
    if (original.hideProfileAndPresence !== form.hideProfileAndPresence)
      params.hidePresence = form.hideProfileAndPresence;
    if (original.allowPrivateMessages !== form.allowPrivateMessages)
      params.allowPrivateMessages = form.allowPrivateMessages;
    params.options = Object.fromEntries(
      Object.entries(form.options || {}).filter(([k, v]) => original.options?.[k as keyof Options] !== v),
    );
    setSaving(true);
    setBusy(true);
    notify("");
    try {
      await updateUserProfileInfo(username, params);
      init(form);
      onSaved?.(form);
      notify("已保存");
    } catch (e) {
      notify(errorText(e));
    } finally {
      setSaving(false);
      setBusy(false);
    }
  }
  const update = (fields: Partial<UserAccountPreferencesSnapshot>) => {
    change({ ...form, ...fields });
    notify("");
  };
  return (
    <>
      <section>
        <fieldset disabled={saving}>
          <h3>@{username}</h3>
          {(["displayName", "location", "website"] as const).map((key, i) => (
            <label key={key}>
              {["昵称", "所在地", "网站"][i]}
              <input value={form[key]} onChange={(e) => update({ [key]: e.target.value })} />
            </label>
          ))}
          <label>
            头衔
            <select value={form.title} onChange={(e) => update({ title: e.target.value })}>
              <option value="">不显示</option>
              {Array.from(new Set([...form.availableTitles, ...badgeTitles])).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            自我介绍
            <textarea
              rows={4}
              disabled={!form.canEditBio}
              placeholder={form.canEditBio ? "" : "未获取到简介原文，请在网页版编辑"}
              value={form.bioRaw}
              onChange={(e) => update({ bioRaw: e.target.value })}
            />
          </label>
          <h3>隐私与通知</h3>
          <label>
            <input
              type="checkbox"
              checked={form.hideProfileAndPresence}
              onChange={(e) => update({ hideProfileAndPresence: e.target.checked })}
            />{" "}
            隐藏公开资料与在线状态
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.allowPrivateMessages}
              onChange={(e) => update({ allowPrivateMessages: e.target.checked })}
            />{" "}
            允许站内私信
          </label>
          {(Object.keys(form.options || {}) as (keyof Options)[]).map((key) => (
            <label key={key}>
              {optionLabels[key][0]}
              <select
                value={form.options![key]}
                onChange={(e) => update({ options: { ...form.options, [key]: Number(e.target.value) } })}
              >
                {optionLabels[key].slice(1).map((label, n) => (
                  <option key={label} value={n}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      </section>
      <footer>
        <span role="status">{status}</span>
        <button className="primary" disabled={!dirty || saving} onClick={save}>
          保存修改
        </button>
      </footer>
    </>
  );
}
