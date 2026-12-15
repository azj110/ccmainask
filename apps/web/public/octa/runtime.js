/* OCTA authenticated transport. No operational fixtures or browser persistence. */
"use strict";
(() => {
  const base = "/uat",
    api = "/api/octa";
  let me,
    payload,
    generation = 0,
    controller,
    current = "command";
  const settings = new Map();
  const page = document.querySelector(".page");
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  notice.className = "octa-notice";
  page.prepend(notice);
  // A failed load stays named on screen with its own Retry until it loads or the filters change.
  const problems = new Map();
  let noticeText = "";
  const paintNotice = () => {
    // A page's table or age problem shows only on that page; others wait until it is open again.
    const here = activeView();
    const list = [...problems.entries()].filter(
      ([key]) => !/^(section|age):/.test(key) || key.endsWith(":" + here),
    );
    notice.classList?.toggle?.("warn", list.length > 0);
    // Setting the text also clears any Retry button from the last paint.
    notice.textContent = [noticeText, ...list.map(([, x]) => x.text)]
      .filter(Boolean)
      .join(" ");
    notice.hidden = !notice.textContent;
    for (const [key, x] of list) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = list.length > 1 ? "Retry " + x.label : "Retry";
      b.className = "mx-action";
      b.style.marginLeft = "8px";
      b.onclick = () => {
        problems.delete(key);
        paintNotice();
        return x.retry();
      };
      notice.append(b);
    }
  };
  // An open dialog sits in the top layer over the page notice, so its words go into that dialog.
  const openDialog = () => {
    try {
      const open = [
        ...(document.querySelectorAll?.("dialog.octa-modal[open]") ?? []),
      ];
      return open[open.length - 1] ?? null;
    } catch {
      return null;
    }
  };
  const show = (text) => {
    const top = openDialog();
    if (top) {
      let alert = [...(top.children ?? [])].find(
        (c) => c.getAttribute?.("role") === "alert",
      );
      if (!alert && text) {
        alert = document.createElement("p");
        alert.setAttribute("role", "alert");
        const head = top.querySelector?.(".m-hd");
        if (head?.after) head.after(alert);
        else top.append(alert);
      }
      if (alert) {
        alert.textContent = text || "";
        if (text) return;
      }
    }
    noticeText = text;
    paintNotice();
  };
  const problem = (key, label, text, retry) => {
    problems.set(key, { label, text, retry });
    paintNotice();
  };
  const fail = (e) =>
    show(
      e.status === 401
        ? "Session expired. Sign in again."
        : e.message || "The figures couldn't be loaded.",
    );
  // What a refused file means, for every role. Codes and source names never reach the screen.
  function downloadWords(code) {
    if (code === "export_limit_exceeded")
      return "This list is too long for one file (more than 10,000 rows). Narrow it with a filter, then download again.";
    if (code === "export_timeout")
      return "The file took too long to prepare. Please try again, or narrow the list first.";
    if (code === "source_unavailable")
      return "This file can't be prepared right now because the source couldn't be read. Please try again shortly.";
    if (code === "csrf_denied")
      return "This page needs a refresh before it can download. Reload it and try again.";
    if (code === "export_cancelled") return "The download was cancelled.";
    if (/scope_denied$/.test(code))
      return "You don't have access to download this list.";
    return "This file can't be prepared for this selection.";
  }
  async function request(path, options = {}, raw = false) {
    const mutation = options.method && options.method !== "GET";
    const r = await fetch(base + path, {
      credentials: "include",
      ...options,
      headers: {
        ...(mutation
          ? {
              "Content-Type": "application/json",
              "x-aster-csrf": "governed-mutation",
            }
          : {}),
        ...options.headers,
      },
    });
    if (!r.ok) {
      const e = Object.assign(
        new Error(
          r.status === 403
            ? "Not authorized for this action"
            : r.status === 409
              ? "Settings changed. Reload before saving."
              : // The status stays on the error; the Retry button carries the action.
                "The figures couldn't be loaded.",
        ),
        { status: r.status },
      );
      if (r.status === 401 && path !== "/auth/login") {
        generation++;
        controller?.abort();
        document.querySelectorAll(".view").forEach((v) => v.replaceChildren());
        document.querySelectorAll("dialog").forEach((d) => d.remove());
        document.getElementById("modal")?.classList.remove("open");
        settings.clear();
        login(me ? "Session expired. Sign in again." : undefined);
      }
      let detail = {};
      try {
        detail = (await r.json()) ?? {};
      } catch {
        /* Not every refusal has a body. */
      }
      e.body = detail;
      // The server's own words for the user, where it has them.
      if (typeof detail.message === "string") e.plain = detail.message;
      if (raw && typeof detail.error === "string") {
        e.code = detail.error;
        if (typeof detail.reason === "string") e.reason = detail.reason;
        e.message = downloadWords(detail.error);
      }
      throw e;
    }
    return raw ? r : r.status === 204 ? null : r.json();
  }
  function element(tag, text, parent, attrs = {}) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    Object.assign(e, attrs);
    if (tag === "button" && !e.className) e.className = "mx-action";
    parent?.append(e);
    return e;
  }
  // PRD: with a pop-up open, Back closes it and leaves the user in place. One history entry
  // stands for whichever pop-up is showing, so replacing one doesn't add a press.
  let backEntry = false;
  let leavingEntry = false;
  let backWatched = false;
  let ownPopstate = null;
  // The page's own Back (octa-app.js) must leave this step alone: closing a pop-up is not a page move.
  window.OCTA_POPUP_BACK = (event) =>
    leavingEntry || backEntry || ownPopstate === event;
  function addBackEntry() {
    window.history.pushState({ octaPopup: true }, "");
    backEntry = true;
  }
  function trackBackButton(d) {
    if (!window.history?.pushState || !window.addEventListener) return;
    if (!backWatched) {
      backWatched = true;
      window.addEventListener("popstate", (event) => {
        ownPopstate = event;
        // Our own step back after a pop-up closed; one may have opened since.
        if (leavingEntry) {
          leavingEntry = false;
          if (document.getElementById("octa-dialog")) addBackEntry();
          return;
        }
        backEntry = false;
        const open = document.getElementById("octa-dialog");
        if (open?.open) open.close();
      });
    }
    if (!backEntry && !leavingEntry) addBackEntry();
    d.addEventListener("close", () => {
      // Replaced by another pop-up: that one now owns the entry.
      queueMicrotask(() => {
        if (backEntry && !document.getElementById("octa-dialog")) {
          backEntry = false;
          leavingEntry = true;
          window.history.back();
        }
      });
    });
  }
  // v21 modal chrome on a native dialog: showModal keeps the focus trap and Esc.
  // stack: opens over an open dialog (a composer over its patient list) instead of replacing it.
  function modal(title, sub, stack = false) {
    const id = stack ? "octa-compose" : "octa-dialog";
    document.getElementById(id)?.remove();
    const opener = stack ? document.activeElement : null;
    const d = element("dialog", null, document.body, {
      id,
      className: "modal octa-modal",
    });
    const head = element("div", null, d, { className: "m-hd" });
    const titles = element("div", null, head);
    element("h3", title, titles);
    if (sub) element("div", sub, titles, { className: "m-sub" });
    const close = element("button", "✕", head, {
      type: "button",
      className: "m-close",
      onclick: () => d.close(),
    });
    close.setAttribute("aria-label", "Close");
    d.addEventListener("close", () => {
      d.remove();
      // Back to the button that opened it, on the list that is still open.
      if (opener?.isConnected && opener.focus) opener.focus();
    });
    if (!stack) trackBackButton(d);
    // The veil closes it, unless a send has disabled the close button.
    d.addEventListener("click", (e) => {
      if (e.target === d && !close.disabled) d.close();
    });
    d.showModal();
    return d;
  }
  // A stacked v21 dialog, so the patient list stays open behind it. Esc means no.
  function confirmDownload(lines, title = "Download this list?") {
    return new Promise((resolve) => {
      const d = element("dialog", null, document.body, {
        id: "octa-confirm",
        className: "modal octa-modal octa-confirm",
      });
      const head = element("div", null, d, { className: "m-hd" });
      element("h3", title, element("div", null, head));
      lines.forEach((line) => element("p", line, d));
      const actions = element("div", null, d, { className: "m-actions" });
      element("button", "Download", actions, {
        type: "button",
        className: "btn-primary",
        onclick: () => {
          resolve(true);
          d.close();
        },
      });
      element("button", "Cancel", actions, {
        type: "button",
        className: "btn-secondary",
        onclick: () => {
          resolve(false);
          d.close();
        },
      });
      d.addEventListener("close", () => {
        resolve(false);
        d.remove();
      });
      d.showModal();
    });
  }
  // One follow-up's state, in words: delivery first, then what has happened since.
  const IST_TIME = (iso) =>
    iso
      ? new Date(iso).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
  function followupStatus(f) {
    const delivery =
      f.deliveryStatus === "sent"
        ? "Delivered"
        : f.deliveryStatus === "pending"
          ? "Delivery pending"
          : f.deliveryStatus === "failed"
            ? "Not delivered"
            : "Delivery not confirmed";
    return [
      delivery,
      f.nudgedAt ? "Reminder sent " + IST_TIME(f.nudgedAt) : "",
      f.escalatedAt ? "Escalated " + IST_TIME(f.escalatedAt) : "",
      f.closedAt
        ? f.closedReason === "leads_closed"
          ? "Closed: leads no longer open"
          : "Closed " + IST_TIME(f.closedAt)
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  // The signed-out card: sign in, Forgot password and Set a new password share it.
  function signinCard(title, text) {
    page.hidden = true;
    document.getElementById("octa-signin")?.remove();
    const veil = element("div", null, document.body, {
      id: "octa-signin",
      className: "signin-veil",
    });
    const f = element("form", null, veil, {
      id: "octa-login",
      className: "signin-card",
    });
    element("h2", title, f);
    const lead = element("p", text, f);
    const field = (label, type, name, autocomplete) =>
      element("input", null, element("label", label, f), {
        type,
        name,
        required: true,
        autocomplete,
      });
    return { f, lead, field };
  }
  function signinLink(text, f, onclick) {
    return element("button", text, f, {
      type: "button",
      className: "si-link",
      onclick,
    });
  }
  function forgotPassword(typed) {
    const { f, lead, field } = signinCard(
      "Forgot password",
      "Enter your user ID, email or phone. If the account has an email, we'll send a link to set a new password.",
    );
    const identifier = field(
      "User ID, email or phone",
      "text",
      "username",
      "username",
    );
    identifier.value = typed || "";
    const b = element("button", "Send reset link", f, {
      type: "submit",
      className: "si-go",
    });
    const error = element("p", "", f, { className: "si-error" });
    error.setAttribute("role", "alert");
    signinLink("Back to sign in", f, () => login());
    f.onsubmit = async (e) => {
      e.preventDefault();
      b.disabled = true;
      error.textContent = "";
      try {
        const r = await request(api + "/account/forgot", {
          method: "POST",
          body: JSON.stringify({ identifier: identifier.value.trim() }),
        });
        lead.textContent =
          r?.message ||
          "If an account matches and has an email, a reset link has been sent.";
        identifier.closest?.("label")?.remove?.();
        b.remove();
      } catch (e) {
        error.textContent =
          e.status === 400
            ? "Enter your user ID, email or phone."
            : "This can't be sent right now. Please try again shortly.";
      } finally {
        b.disabled = false;
      }
    };
    identifier.focus?.();
  }
  function resetPassword(token) {
    const { f, lead, field } = signinCard(
      "Set a new password",
      "Choose a new password of 12 or more characters. You'll sign in with it next.",
    );
    const expired = () => {
      lead.textContent =
        "This reset link has expired or was already used. Ask for a new one.";
      f.replaceChildren(f.firstChild, lead);
      signinLink("Forgot password?", f, () => forgotPassword());
      signinLink("Back to sign in", f, () => login());
    };
    if (!/^[A-Za-z0-9_-]{43}$/.test(token || "")) return expired();
    const password = field(
        "New password",
        "password",
        "new-password",
        "new-password",
      ),
      confirm = field(
        "Confirm new password",
        "password",
        "confirm-password",
        "new-password",
      );
    password.minLength = 12;
    const b = element("button", "Set password", f, {
      type: "submit",
      className: "si-go",
    });
    const error = element("p", "", f, { className: "si-error" });
    error.setAttribute("role", "alert");
    signinLink("Back to sign in", f, () => login());
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (password.value.length < 12)
        return void (error.textContent =
          "Use 12 or more characters for the new password.");
      if (password.value !== confirm.value)
        return void (error.textContent = "The two passwords don't match.");
      b.disabled = true;
      error.textContent = "";
      try {
        await request(api + "/account/reset", {
          method: "POST",
          body: JSON.stringify({ token, password: password.value }),
        });
        password.value = confirm.value = "";
        login("Password set. Sign in with your new password.");
      } catch (e) {
        if (e.body?.error === "reset_link_invalid") expired();
        else
          error.textContent =
            "The password can't be set right now. Please try again shortly.";
      } finally {
        b.disabled = false;
      }
    };
  }
  function login(message) {
    const { f, field } = signinCard(
      "CarePro Command Center",
      message ||
        "Your role and scope come from this sign-in. They cannot be switched inside the product.",
    );
    const username = field(
        "User ID, email or phone",
        "text",
        "username",
        "username",
      ),
      password = field("Password", "password", "password", "current-password");
    const b = element("button", "Sign in", f, {
      type: "submit",
      className: "si-go",
    });
    const error = element("p", "", f, { className: "si-error" });
    error.setAttribute("role", "alert");
    signinLink("Forgot password?", f, () =>
      forgotPassword(username.value.trim()),
    );
    f.onsubmit = async (e) => {
      e.preventDefault();
      b.disabled = true;
      try {
        await request("/auth/login", {
          method: "POST",
          body: JSON.stringify({
            username: username.value,
            password: password.value,
          }),
        });
        password.value = "";
        location.reload();
      } catch (e) {
        error.textContent =
          e.status === 401 ? "Invalid credentials" : e.message;
      } finally {
        b.disabled = false;
      }
    };
  }
  const viewName = (v) => (v === "command-center" ? "command" : v);
  // PRD navigation by role: leadership lands on its own level's Command Center.
  // Ticks still apply: removing command-center removes all three levels.
  const landingView = (v) => {
    const name = viewName(v);
    if (name !== "command") return name;
    return ["cxo", "admin"].includes(me.profile.role)
      ? "group"
      : me.profile.role === "cluster-head"
        ? "cluster"
        : name;
  };
  const activeView = () => window.OCTA_RENDER?.currentView?.() ?? current;
  // Page names for notices; internal view keys never reach the screen.
  const VIEW_NAMES = {
    command: "Command Center",
    overview: "Command Center",
    insights: "Insights",
    payorwise: "Payor Wise Conversion",
    group: "Group Command Center",
    cluster: "Cluster Command Center",
    compliance: "Compliance",
    conversion: "Conversion",
    advised: "Advised",
    pipeline: "Pipeline",
    slm: "SLM Performance",
    reports: "Reports",
    settings: "Settings",
    doctor: "Doctor",
  };
  // Owner 2026-12-08: Payor Wise Conversion is hidden for everyone until management agrees its payor
  // logic (next release): no tab, no button on Command Center or Conversion, and its address is refused.
  const PAYORWISE_RELEASED = false;
  function permitted(v) {
    if (v === "payorwise" && !PAYORWISE_RELEASED) return false;
    return (
      me?.pages?.map(viewName).includes(v) ||
      // Insights reads the Command Center's hospitals.
      (v === "insights" && me?.pages?.includes("command-center")) ||
      // Payor Wise Conversion opens from Command Center and from Conversion (owner 2026-12-07).
      (v === "payorwise" &&
        (me?.pages?.includes("command-center") ||
          me?.pages?.includes("conversion"))) ||
      (me?.pages?.includes("command-center") &&
        ((v === "cluster" &&
          ["cluster-head", "cxo", "admin"].includes(me?.profile.role)) ||
          (v === "group" && ["cxo", "admin"].includes(me?.profile.role))))
    );
  }
  // The pair with this name or key, when this user holds the whole pair.
  function unitGroup(name) {
    return name
      ? (me?.unitGroups || []).find((g) => g.label === name || g.key === name)
      : undefined;
  }
  // The pair granted as one unit (owner 2026-12-09: Banjara Hills with COPC, Vizag) that this unit belongs to.
  function togetherGroup(key) {
    return (me?.unitGroups || []).find(
      (g) => g.together && g.members.some((m) => m.key === key),
    );
  }
  function unitKey() {
    const f = window.OCTA_RENDER?.filters() || {};
    const name = f.unit;
    // A combined unit acts as its picked member, else its first (Banjara Hills, Health City).
    const group = unitGroup(name);
    if (group)
      return (group.members.find((m) => m.key === f.member) || group.members[0])
        .key;
    const u = me.units.find((u) => u.label === name || u.key === name);
    if (!u) throw new Error("Choose one authorized unit");
    return u.key;
  }
  function filterQuery(filters) {
    filters = {
      ...filters,
      from: filters.from ?? filters.dateFrom,
      to: filters.to ?? filters.dateTo,
    };
    const q = new URLSearchParams();
    const name = filters.unit;
    // A combined unit (owner decision 2026-12-03): Both, or one member from its sub-filter. Banjara's
    // Both is Banjara itself (COPC rolled in), so it keeps the address it always had.
    const group = unitGroup(name);
    if (group) {
      const member = group.members.find((m) => m.key === filters.member);
      if (member) {
        q.set("unit", group.key);
        q.set("member", member.key);
      } else q.set("unit", group.split ? group.members[0].key : group.key);
    } else if (name && !["All", "All units"].includes(name)) {
      const unit = me.units.find((u) => u.key === name || u.label === name);
      if (!unit) throw new Error("Unit is not authorized");
      q.set("unit", unit.key);
    }
    const basis = filters.base ?? filters.basis ?? "adv";
    if (!["adv", "advised", "op"].includes(basis))
      throw new Error("Invalid basis");
    q.set("base", basis === "op" ? "op" : "advised");
    // A custom date range leaves period empty; the server rejects an empty value.
    for (const k of ["from", "to", "payor", "casemix", "period", "specialty"])
      if (filters[k] != null && filters[k] !== "") q.set(k, String(filters[k]));
    // All is the server's default, so an unfiltered read keeps the address it always had.
    if (q.get("specialty") === "All") q.delete("specialty");
    return q;
  }
  function validate(p) {
    // Quotes are data, not a reason to reject identities: JS/attribute sinks encode them.
    // ponytail: retain markup/entity/backslash/backtick rejection until every legacy text sink is migrated.
    const check = (v, path = "payload") => {
      if (
        typeof v === "string" &&
        (/[<`\\]/.test(v) || /&(?:#|[A-Za-z][A-Za-z0-9]+;)/.test(v))
      ) {
        if (path.startsWith("payload.reports.momHeaders.") && !/[<]/.test(v))
          return;
        if (
          path.startsWith("payload.meta.viewWindows.") &&
          !/[<`\\]/.test(v.replace(/<\/?b>/g, ""))
        )
          return;
        throw new Error(
          "Unsafe legacy template value at " + path + "; data unavailable",
        );
      }
      if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) {
          if (/[<`\\]/.test(k) || /&(?:#|[A-Za-z][A-Za-z0-9]+;)/.test(k))
            throw new Error("Unsafe template key; data unavailable");
          check(x, path + "." + k);
        }
    };
    check(p);
    if (
      p?.meta?.schemaVersion !== "v21.1" ||
      !p.scope?.units?.length ||
      !p.db ||
      !p.units
    )
      throw new Error("Payload contract unavailable");
    for (const u of p.scope.units)
      if (
        !me.units.some((a) => a.label === u.name || a.key === u.unitId) &&
        !unitGroup(u.unitId)
      )
        throw new Error("Payload scope mismatch");
    return p;
  }
  // Service figures and trend history arrive after first paint, one read at a time, so a slow read
  // never holds the page and a failed one never touches figures already on it.
  const pendingLate = new WeakMap();
  const sections = new WeakMap();
  const SECTION_VIEWS = [
    "compliance",
    "conversion",
    "advised",
    "pipeline",
    "slm",
    "reports",
    "overview",
    "insights",
    "payorwise",
  ];
  function merge(target, patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        target[key] &&
        typeof target[key] === "object" &&
        !Array.isArray(target[key])
      )
        merge(target[key], value);
      else target[key] = value;
    }
  }
  function applySection(target, result) {
    target.meta.unavailable = target.meta.unavailable || {};
    // A read that ran out of time whole comes back under the page's own key (data-routes.ts); an
    // answer with any table in it, from a later ask, replaces that, or the page stayed blank.
    if (result.section && (result.available || []).length)
      delete target.meta.unavailable[result.section];
    for (const key of result.available || [])
      delete target.meta.unavailable[key];
    for (const [key, reason] of Object.entries(result.unavailable || {}))
      target.meta.unavailable[key] = { status: "source_unavailable", reason };
    merge(target, result.patch || {});
  }
  // One page's tables, on demand. A failure marks only that page's section.
  // The Conversion page's service tabs read the Advised section's service rows (data-routes.ts).
  const sectionPermitted = (view) =>
    permitted(view) ||
    (view === "advised" && permitted("conversion")) ||
    // The tables under the Command Center's cards, on every level.
    (view === "overview" && !!me?.pages?.includes("command-center"));
  function loadViewSection(view) {
    return trackBusy(loadViewSectionNow(view));
  }
  // The page on screen draws this section's tables: its own, or the Command Center levels' Overview
  // tables, so a background fill of those redraws the level showing them (CTI stayed blank, 2026-12-07).
  const HOME_VIEWS = ["command", "group", "cluster"];
  const showsSection = (view) =>
    activeView() === view ||
    (view === "overview" && HOME_VIEWS.includes(activeView()));
  const failedParts = (r) =>
    Object.values(r?.unavailable || {}).filter((v) => v === "Not available")
      .length;
  async function loadViewSectionNow(view) {
    const p = payload;
    if (!p || !SECTION_VIEWS.includes(view) || !sectionPermitted(view)) return;
    if (
      p.meta.detail === "shell" ||
      p.meta.sourceStatus === "source_unavailable"
    )
      return;
    const loaded = sections.get(p) || new Map();
    sections.set(p, loaded);
    if (loaded.has(view)) return;
    loaded.set(view, null);
    const id = generation;
    let result;
    let url = "";
    try {
      const selected = window.OCTA_RENDER.filters();
      const q = filterQuery({
        ...selected,
        // Hidden filters are never applied (PRD): same rule as the page refetch.
        casemix: ["conversion", "advised", "pipeline", "slm"].includes(view)
          ? selected.casemix
          : "All",
      });
      url = api + "/section/" + view + "?" + q;
      result = await requestOnceMore(url);
      validate({ ...p, sectionCheck: result });
      // On a range nobody has read yet, the busy cluster can run a section's later statements out
      // of the request's time, and those tables come back Not available. The statements that
      // finished are cached, so one quiet retry a few seconds later usually completes the rest.
      if (failedParts(result)) {
        const wait =
          typeof window.OCTA_RETRY_MS === "number"
            ? window.OCTA_RETRY_MS
            : 3000;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (id === generation) {
          try {
            const again = await request(url);
            validate({ ...p, sectionCheck: again });
            if (failedParts(again) < failedParts(result)) result = again;
          } catch (e) {
            if (e.status === 401) {
              loaded.delete(view);
              return;
            }
          }
        }
      }
    } catch (e) {
      // Not applied, so not loaded: the page asks again once the session is back.
      if (e.status === 401) {
        loaded.delete(view);
        return;
      }
      result = {
        patch: {},
        available: [],
        unavailable: { ["section:" + view]: "Not available" },
      };
    }
    // A newer load replaced p while this read was in flight: drop the answer, and the
    // in-flight mark with it, so a later render of this payload asks again.
    if (id !== generation || sections.get(payload) !== loaded) {
      if (loaded.get(view) === null) loaded.delete(view);
      return;
    }
    loaded.set(view, result);
    applySection(payload, result);
    if (result.figures?.stale)
      problem("age:" + view, view, result.figures.note, () => {
        loaded.delete(view);
        return loadViewSection(view);
      });
    // Reasons a read can recover from, not a target nobody has approved.
    if (Object.values(result.unavailable || {}).includes("Not available")) {
      // Stays marked until Retry: this page's own render would otherwise ask again at once.
      const raise = () =>
        problem(
          "section:" + view,
          VIEW_NAMES[view] || view,
          (VIEW_NAMES[view] || "This page's") + " tables didn't load.",
          () => {
            loaded.delete(view);
            return loadViewSection(view);
          },
        );
      // Tables that ran out of time are being read in the background: ask again until they are in,
      // and only then say they didn't load.
      const alive = () => id === generation && sections.get(payload) === loaded;
      if (!url) raise();
      else {
        // While this runs the page says its tables are still loading, not that they are missing.
        filling.set("section:" + view, alive);
        void trackBusy(
          fillUntil({
            alive,
            current: result,
            missing: failedParts,
            ask: async () => {
              const again = await request(url);
              validate({ ...p, sectionCheck: again });
              return again;
            },
            apply: async (again) => {
              loaded.set(view, again);
              applySection(payload, again);
              if (showsSection(view))
                await window
                  .OCTA_RENDER(payload, { view: activeView() })
                  .catch(fail);
            },
          }).then(async (left) => {
            if (filling.get("section:" + view) === alive)
              filling.delete("section:" + view);
            if (left && alive()) {
              raise();
              if (showsSection(view))
                await window
                  .OCTA_RENDER(payload, { view: activeView() })
                  .catch(fail);
            }
          }),
        );
      }
    }
    if (activeView() === view)
      await window.OCTA_RENDER(payload, { view }).catch(fail);
  }
  // Another page's table for this one: applied when it lands, then this page redraws.
  // While a page's later figures are still on their way, a "Loading figures…" pill says so
  // (review 2026-12-03): a card that reads "Not available" until then looked like no data.
  let busyCount = 0;
  function syncBusyPill() {
    if (
      typeof document === "undefined" ||
      typeof document.getElementById !== "function" ||
      typeof document.createElement !== "function" ||
      typeof document.body?.appendChild !== "function"
    )
      return;
    let pill = document.getElementById("octa-loading-pill");
    if (!pill && busyCount > 0) {
      pill = document.createElement("div");
      pill.id = "octa-loading-pill";
      pill.setAttribute("role", "status");
      pill.setAttribute("aria-live", "polite");
      pill.innerHTML =
        '<span class="olp-spin" aria-hidden="true"></span>Loading figures…';
      document.body.appendChild(pill);
    }
    if (pill) pill.hidden = busyCount === 0;
  }
  // A read that ran out of time on the server is read again there in the background (backfill.ts), so
  // asking again a little later finds more of it. The loader stays up meanwhile (review 2026-12-03:
  // "put a loader on screen if the entire dashboard is not updated"). About three minutes at most.
  const fillTries = () =>
    typeof window.OCTA_FILL_TRIES === "number" ? window.OCTA_FILL_TRIES : 18;
  const fillWait = () =>
    typeof window.OCTA_FILL_MS === "number" ? window.OCTA_FILL_MS : 10000;
  async function fillUntil({ alive, current, missing, ask, apply }) {
    let left = missing(current);
    for (let i = 0, tries = fillTries(); i < tries && left > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, fillWait()));
      if (!alive()) return 0;
      let again;
      try {
        again = await ask();
      } catch (e) {
        if (e.status === 401) return 0;
        continue;
      }
      if (!alive()) return 0;
      const now = missing(again);
      if (now < left) {
        await apply(again);
        left = now;
      }
    }
    return left;
  }
  function trackBusy(promise) {
    busyCount++;
    syncBusyPill();
    return Promise.resolve(promise).finally(() => {
      busyCount = Math.max(0, busyCount - 1);
      syncBusyPill();
    });
  }
  async function loadOtherSection(view) {
    const p = payload,
      viewing = activeView();
    if (!p || !SECTION_VIEWS.includes(view) || !sectionPermitted(view)) return;
    const loaded = sections.get(p) || new Map();
    sections.set(p, loaded);
    if (loaded.has(view)) return;
    await loadViewSection(view);
    if (activeView() === viewing && payload)
      await window.OCTA_RENDER(payload, { view: viewing }).catch(fail);
  }
  function applyCards(cards, patch) {
    for (const card of cards || [])
      if (patch?.[card.key]) Object.assign(card, patch[card.key]);
  }
  function applyLate(target, late) {
    applyCards(target.cmdKpis, late.home);
    for (const row of late.scorecards || []) {
      const scorecard = target[row.scope]?.[row.name];
      if (!scorecard) continue;
      applyCards(scorecard.cmdKpis, row.cards);
      merge(scorecard, row.patch || {});
      // Rows of one service come from different reads, so only this read's rows change.
      for (const [service, cells] of Object.entries(row.mom || {}))
        for (const [index, values] of Object.entries(cells)) {
          const momRow = scorecard.momRows?.[service]?.[index];
          if (momRow) {
            momRow[1] = values;
            // The row said why it had no figures; now it has them.
            if (values) momRow[2] = "pct";
          }
        }
    }
    for (const service of target.advised?.services || [])
      if (late.services?.[service.id])
        Object.assign(service, late.services[service.id]);
    merge(target, late.patch || {});
    for (const key of late.available || [])
      if (target.meta.unavailable) delete target.meta.unavailable[key];
  }
  // A card still waiting when its read failed must stop saying it is loading.
  function stopLoading(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (item === "Loading…" && (key === "reason" || key === "sub"))
        value[key] = "Not available";
      else stopLoading(item);
    }
  }
  async function loadLate(p, filters, parts) {
    const id = generation;
    let failed = [];
    // Until these settle, and if they fail, the notice with Retry speaks for trends.
    p.meta.lateSettled = false;
    // Applied in order, fetched two at a time: the next part is on its way while this one is drawn.
    // With the figure cache most answers take well under a second, so the wait was mostly round trips.
    // At most two cold reads from one page reach the cluster at once.
    const fetchLate = (part) => {
      const q = filterQuery(filters);
      q.set("detail", part.detail);
      if (part.part) q.set("part", part.part);
      // Never rejects: a prefetched answer may wait a while before it is looked at.
      return trackBusy(requestOnceMore(api + "/payload?" + q)).then(
        (late) => {
          try {
            validate({ ...p, lateCheck: late });
            return late;
          } catch {
            return null;
          }
        },
        (e) => (e.status === 401 ? SESSION_LOST : null),
      );
    };
    let next = parts.length ? fetchLate(parts[0]) : null;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const current = next;
      next = i + 1 < parts.length ? fetchLate(parts[i + 1]) : null;
      const late = await current;
      if (late === SESSION_LOST) return;
      if (id !== generation || payload !== p) return;
      if (late?.status === "available") {
        applyLate(p, late);
        if (late.figures?.stale)
          problem("age:late", "trends", late.figures.note, () =>
            loadLate(p, filters, [part]),
          );
      } else {
        failed.push(part);
        if (part.detail === "service") stopLoading(p);
      }
      await window.OCTA_RENDER(p, { view: activeView() }).catch(fail);
      if (id !== generation || payload !== p) return;
    }
    // Parts that ran out of time: asked again until they are in (fillUntil), loader up meanwhile.
    if (failed.length) {
      let waiting = failed;
      const left = await trackBusy(
        fillUntil({
          alive: () => id === generation && payload === p,
          current: waiting,
          missing: (parts) => parts.length,
          ask: async () => {
            const still = [];
            for (const part of waiting) {
              const late = await fetchLate(part);
              if (late === SESSION_LOST)
                throw Object.assign(new Error("session"), { status: 401 });
              if (id !== generation || payload !== p) return waiting;
              if (late?.status === "available") applyLate(p, late);
              else still.push(part);
            }
            return still;
          },
          apply: async (still) => {
            waiting = still;
            await window.OCTA_RENDER(p, { view: activeView() }).catch(fail);
          },
        }),
      );
      if (id !== generation || payload !== p) return;
      if (!left) failed = [];
      else failed = waiting;
    }
    p.meta.lateSettled = !failed.some((x) => x.detail === "history");
    if (p.meta.lateSettled)
      await window.OCTA_RENDER(p, { view: activeView() }).catch(fail);
    const retry = (detail, label, text) => {
      const parts = failed.filter((x) => x.detail === detail);
      if (parts.length)
        problem("late:" + detail, label, text, () =>
          loadLate(p, filters, parts),
        );
    };
    retry(
      "service",
      "figures",
      "CT, MRI, PET, Pharmacy and Lab figures: not available.",
    );
    retry("history", "trends", "Trend history: not available.");
  }
  // A first read of a selection nobody has asked for yet (a payor, a past month) can outrun
  // the gateway's time limit while the figures are still being worked out. One quiet retry,
  // a few seconds later, usually finds them ready, so the page does not say "not available".
  async function requestOnceMore(url, options) {
    try {
      return await request(url, options);
    } catch (e) {
      if (
        e.name === "AbortError" ||
        [400, 401, 403, 404].includes(e.status) ||
        options?.signal?.aborted
      )
        throw e;
      const wait =
        typeof window.OCTA_RETRY_MS === "number" ? window.OCTA_RETRY_MS : 3000;
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (options?.signal?.aborted)
        throw new DOMException("Superseded", "AbortError");
      return request(url, options);
    }
  }
  const SESSION_LOST = Symbol("session lost");
  function startLate(p) {
    const filters = pendingLate.get(p);
    if (!filters || p.meta.sourceStatus === "source_unavailable") return;
    pendingLate.delete(p);
    return loadLate(p, filters, p.meta.late || []);
  }
  // Reads being asked again after running out of time (fillUntil), each with whether it is still for the
  // page on screen: a page says "still loading" for these, and "not available" only once they stop.
  const filling = new Map();
  const CORE_STILL_LOADING = "Still loading figures for this selection…";
  const CORE_NOT_AVAILABLE =
    "Not available. Figures below are not confirmed zero counts.";
  const isFilling = (key) => !!filling.get(key)?.();
  // The headline figures that ran out of time: asked again, and the page redrawn on the fuller answer.
  async function fillCore(p, filters) {
    let current = p;
    const q = filterQuery(filters);
    q.set("detail", "core");
    const mine = () => payload === current;
    filling.set("core", mine);
    await fillUntil({
      alive: () => payload === current,
      current: p,
      missing: (x) => Number(x?.meta?.incomplete) || 0,
      ask: async () => validate(await request(api + "/payload?" + q)),
      apply: async (fresh) => {
        payload = fresh;
        current = fresh;
        pendingLate.set(fresh, filters);
        if (fresh.meta.sourceStatus !== "source_unavailable") {
          problems.delete("core");
          show("");
        }
        await window.OCTA_RENDER(fresh, { view: activeView() }).catch(fail);
      },
    });
    if (filling.get("core") === mine) filling.delete("core");
    // Given up with figures still missing: drawn again, now saying they are not available.
    if (mine() && Number(current.meta?.incomplete)) {
      if (current.meta.sourceStatus === "source_unavailable")
        show(CORE_NOT_AVAILABLE);
      await window.OCTA_RENDER(current, { view: activeView() }).catch(fail);
    }
  }
  async function refetch(filters = {}) {
    const id = ++generation;
    controller?.abort();
    controller = new AbortController();
    problems.clear();
    show("Loading…");
    document
      .querySelectorAll(".view")
      .forEach((v) => (v.style.visibility = "hidden"));
    // The notice sits above the masthead; this loader sits where the figures will appear.
    document.querySelector(".main")?.classList.add("octa-busy");
    try {
      const q = filterQuery(filters);
      q.set("detail", "core");
      const p = validate(
        await requestOnceMore(api + "/payload?" + q, {
          signal: controller.signal,
        }),
      );
      if (id !== generation) throw new DOMException("Superseded", "AbortError");
      payload = p;
      pendingLate.set(p, filters);
      if (p.meta.incomplete) void trackBusy(fillCore(p, filters));
      show(
        p.meta.sourceStatus !== "source_unavailable"
          ? ""
          : p.meta.incomplete
            ? CORE_STILL_LOADING
            : CORE_NOT_AVAILABLE,
      );
      return p;
    } catch (e) {
      if (e.name !== "AbortError" && e.status !== 401 && e.status !== 403) {
        // One failing load must not take Settings and navigation with it.
        try {
          const q = filterQuery(filters);
          q.set("detail", "shell");
          const p = validate(
            await request(api + "/payload?" + q, {
              signal: controller.signal,
            }),
          );
          if (id !== generation)
            throw new DOMException("Superseded", "AbortError");
          payload = p;
          show("");
          problem(
            "core",
            "page",
            "Not available. Figures below are not confirmed zero counts.",
            async () => {
              const fresh = await refetch(filters);
              await window.OCTA_RENDER(fresh, { view: activeView() });
            },
          );
          return p;
        } catch (fallback) {
          if (fallback.name === "AbortError") throw fallback;
        }
      }
      if (e.name !== "AbortError") {
        document.querySelectorAll(".view").forEach((v) => v.replaceChildren());
        fail(e);
      }
      throw e;
    } finally {
      if (id === generation) {
        document
          .querySelectorAll(".view")
          .forEach((v) => (v.style.visibility = ""));
        document.querySelector(".main")?.classList.remove("octa-busy");
      }
    }
  }
  const store = {
    async getItem(key) {
      if (
        key !== "octaConvViews" &&
        typeof me !== "undefined" &&
        (!me?.profile.admin || !permitted("settings"))
      )
        throw new Error("Not authorized for this action");
      if (!settings.has(key)) {
        const v = await request(api + "/settings/" + encodeURIComponent(key));
        if (!Number.isInteger(v.version))
          throw new Error("Invalid setting version");
        settings.set(key, v);
      }
      return settings.get(key).value;
    },
    async setItem(key, value, expectedVersion) {
      if (
        key !== "octaConvViews" &&
        typeof me !== "undefined" &&
        (!me?.profile.admin || !permitted("settings"))
      )
        throw new Error("Not authorized for this action");
      if (!settings.has(key)) await store.getItem(key);
      const prior = settings.get(key);
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      try {
        if (expectedVersion !== undefined && prior.version !== expectedVersion)
          throw new Error("Setting version changed; reload before approving");
        const result = await request(
          api + "/settings/" + encodeURIComponent(key),
          {
            method: "PUT",
            body: JSON.stringify({
              value: parsed,
              expectedVersion: prior.version,
            }),
          },
        );
        const check = await request(
          api + "/settings/" + encodeURIComponent(key),
        );
        // Key order is the store's, not the sender's: compare the values, not their text.
        const stable = (v) =>
          JSON.stringify(v, (_k, x) =>
            x && typeof x === "object" && !Array.isArray(x)
              ? Object.fromEntries(
                  Object.keys(x)
                    .sort()
                    .map((k) => [k, x[k]]),
                )
              : x,
          );
        if (
          check.version !== prior.version + 1 ||
          stable(check.value) !== stable(parsed) ||
          result.version !== check.version
        )
          throw new Error("Save could not be verified; reload settings");
        settings.set(key, check);
        return check.value;
      } catch (e) {
        settings.delete(key);
        throw e;
      }
    },
  };
  const PIPELINE_AGE_TOKENS = new Map([
    [">=14 days", "stale"],
    ["0–7 days", "0-7"],
    ["8–14 days", "8-14"],
    ["15–30 days", "15-30"],
    ["31–60 days", "31-60"],
    ["61+ days", "61-89"],
  ]);
  const AGE_BOUNDS = {
    stale: [14, 36500],
    "0-7": [0, 7],
    "8-14": [8, 14],
    "8-30": [8, 30],
    // The stale part of 8-30 days: what the 8-30 page filter and the stale tile share.
    "14-30": [14, 30],
    "0-14": [0, 14],
    "15-30": [15, 30],
    "31-60": [31, 60],
    "61-89": [61, 36500],
    over30: [31, 36500],
    14: [14, 14],
  };
  // The token for the overlap of two age bands, or null when nothing can be in both.
  const ageOverlap = (a, b) => {
    const lo = Math.max(AGE_BOUNDS[a][0], AGE_BOUNDS[b][0]);
    const hi = Math.min(AGE_BOUNDS[a][1], AGE_BOUNDS[b][1]);
    if (lo > hi) return null;
    return (
      Object.keys(AGE_BOUNDS).find(
        (key) => AGE_BOUNDS[key][0] === lo && AGE_BOUNDS[key][1] === hi,
      ) ?? null
    );
  };
  // A list's size for a card, from the list's own summary read: the card and its popup agree.
  // The whole summary (total, and a priced list's rupee amount) for a card.
  // extra: a page's own narrowing (department and doctor labels), as its list opens with them.
  async function listSummary(kind, extra = {}) {
    const q = filterQuery({ ...window.OCTA_RENDER.filters(), casemix: "All" });
    q.set("view", "summary");
    Object.entries(extra).forEach(([key, value]) => {
      if (value) q.set(key, value);
    });
    const r = await requestOnceMore(
      api + "/list/" + encodeURIComponent(kind) + "?" + q,
    );
    return r?.summary ?? null;
  }
  async function listTotal(kind) {
    const q = filterQuery({ ...window.OCTA_RENDER.filters(), casemix: "All" });
    q.set("view", "summary");
    const r = await requestOnceMore(
      api + "/list/" + encodeURIComponent(kind) + "?" + q,
    );
    return Number.isFinite(r?.summary?.total) ? r.summary.total : null;
  }
  function actionFilters(kind, scope) {
    const selected = window.OCTA_RENDER.actionFilters?.(kind) || {};
    // Legacy department selectors display aliases, not proven raw source values.
    if (Object.hasOwn(selected, "department"))
      throw new Error(
        "This department filter can't narrow a list here, so nothing was opened.",
      );
    const filters = { ...window.OCTA_RENDER.filters(), ...selected, ...scope };
    // A tile's band and the page's Lead Age filter are both in force: the list holds their overlap.
    if (selected.age && scope.ageSubset) {
      const pageBand = PIPELINE_AGE_TOKENS.get(selected.age);
      const overlap = pageBand && ageOverlap(pageBand, scope.ageSubset);
      if (overlap === null) filters.nothingMatches = true;
      filters.ageSubset = overlap ?? scope.ageSubset;
      delete filters.age;
    }
    if (
      selected.challenge &&
      scope.challenge &&
      selected.challenge !== scope.challenge
    )
      filters.nothingMatches = true;
    // Validate the clicked unit before rejecting unsupported subsets; never use the global unit instead.
    filterQuery(filters);
    const supported = [
      "unit",
      "from",
      "to",
      "dateFrom",
      "dateTo",
      "payor",
      "casemix",
      "base",
      "basis",
      "period",
      "persona",
      "specialty",
      "datePreset",
      "label",
      "title",
      "sub",
      "total",
    ];
    // Only exact legacy labels are aliases; predicates are never evaluated.
    if (
      kind === "pipeline" &&
      filters.age != null &&
      filters.age !== "" &&
      filters.age !== "All"
    ) {
      const ageSubset = PIPELINE_AGE_TOKENS.get(filters.age);
      if (
        !ageSubset ||
        (Object.hasOwn(filters, "ageSubset") && filters.ageSubset !== ageSubset)
      )
        throw new Error(
          "This Lead Age selection can't narrow the list, so nothing was opened.",
        );
      filters.ageSubset = ageSubset;
      delete filters.age;
    }
    if (
      Object.hasOwn(filters, "ageSubset") &&
      (kind !== "pipeline" ||
        ![
          "stale",
          "0-7",
          "8-14",
          "8-30",
          "14-30",
          "0-14",
          "15-30",
          "31-60",
          "61-89",
          "over30",
          "14",
        ].includes(filters.ageSubset))
    )
      throw new Error(
        "This Lead Age selection can't narrow the list, so nothing was opened.",
      );
    supported.push(
      "ageSubset",
      "doctor",
      "department",
      "reasonGroup",
      "challenge",
      "procedure",
      "deptLabel",
      "doctorLabel",
      "slm",
      "service",
      "adviceFlag",
      "nothingMatches",
      "emptyText",
      "payorName",
      "admissionType",
      "estimateGiven",
      "leadAge",
      "listDepartment",
      "listStatus",
      "listSource",
      "leadSource",
      "capturedSource",
      "converted",
      "pageCohort",
      "fromDoctorPage",
      "emailAs",
      // Several departments or doctors at once (JSON lists), and the Compliance patient list.
      "deptLabels",
      "doctorLabels",
      "listDepartments",
      "listDoctors",
      "patientList",
    );
    // The chart's "Details" lists every challenge; only a real value narrows.
    if (filters.challenge === "breakdown") delete filters.challenge;
    if (
      Object.hasOwn(filters, "department") &&
      (typeof filters.department !== "string" ||
        filters.department.length > 200 ||
        // eslint-disable-next-line no-control-regex -- exact server-side C0 boundary
        /[\x00-\x1f\x7f]/.test(filters.department))
    )
      throw new Error(
        "This department can't narrow the list, so nothing was opened.",
      );
    const unsupported = Object.keys(filters).filter(
      (k) =>
        !supported.includes(k) &&
        filters[k] != null &&
        filters[k] !== "" &&
        filters[k] !== "All",
    );
    if (unsupported.length)
      throw new Error(
        "This list can't be narrowed by a filter you have set on the page, so nothing was opened. Clear that filter and try again.",
      );
    return filters;
  }
  const DRILL_TITLES = {
    pipeline: [
      "Pipeline — UHID-level detail",
      "Current pipeline snapshot · patient-level open leads",
    ],
    olderOpen: [
      "Older open leads — UHID detail",
      "Open 90 days or more · counted as Lost, reason Aged out",
    ],
    lost: ["Lost leads — UHID detail", "Patients lost in this window"],
    captured: [
      "Captured leads — UHID detail",
      "Patients captured in this window",
    ],
    advised: ["Advised leads — UHID detail", "Patients advised in this window"],
    admitted: [
      "Admitted leads — UHID detail",
      "Patients admitted in this window",
    ],
    recon: [
      "Recon — admitted from advised vs HIS admissions",
      "HIS admissions with no converted advised lead, and converted leads with no HIS admission",
    ],
    billedNotCap: [
      "Recon — billed but not captured",
      "OPDs billed in HIS with no capture within a day",
    ],
    billedVisits: [
      "OPD billed — patient detail",
      "OPD visits billed in HIS in this window",
    ],
    capNotBilled: [
      "Recon — captured but not billed",
      "Captures with no OPD bill in HIS within a day",
    ],
    neverCalled: ["Never called — UHID detail", "No first-touch call yet"],
    calls: [
      "Call Coverage — Full Detail",
      "Advised leads with follow-up status",
    ],
    converted: ["Total Leads Converted — Full Detail", "Converted leads"],
    opp: ["OPP — patient detail", ""],
  };
  // Why a list can't open, in words for every role. Server reasons name source
  // mappings, so they stay an extra line for Admin.
  const LIST_WHY = {
    recon:
      "Not available right now because hospital admissions couldn't be matched to CarePro leads.",
    billedNotCap:
      "Not available right now because OPD bills couldn't be matched to captures.",
    billedVisits:
      "Not available right now because the OPD bills couldn't be read. Please try again shortly.",
    capNotBilled:
      "Not available right now because captures couldn't be matched to OPD bills.",
    neverCalled:
      "Not available yet because the SLM call records aren't mapped to leads yet.",
    calls:
      "Not available yet because the SLM call records aren't mapped to leads yet.",
    converted:
      "Not available yet because the source list doesn't yet show how each converted lead came in.",
    opp: "Not available right now because the OPP patients couldn't be read. Please try again shortly.",
    billed:
      "Not available because billed visits have no patient details here. Only captured prescriptions can be listed by patient.",
  };
  const LIST_READ_FAILED =
    "Not available right now because the source couldn't be read. Please try again shortly.";
  // The server's reason when a list's read failed or ran out of time (drill.ts), not a missing source.
  const LIST_READ_REASON = "Drill source unavailable";
  const LIST_BUSY =
    "This list took too long to load because the data source is busy. Please retry.";
  const COMPOSE_TITLES = {
    sendLeads: "Send leads to the Operations Head",
    alertDepartment: "Alert the department SLM",
    alertCoordinator: "Alert the coordinator",
    followup: "Ask for follow-up",
    workNow: "Work now — stale leads by SLM",
    lostList: "Email the lost leads list",
    reconList: "Email the reconcile list",
    rowEmail: "Email this list",
    hco: "Email the HCO",
    metricOwner: "Email the metric owner",
  };
  const AGE_LABELS = {
    stale: "14 days or more",
    "0-7": "0–7 days",
    "8-14": "8–14 days",
    "8-30": "8–30 days",
    "14-30": "14–30 days",
    "0-14": "0–14 days",
    "15-30": "15–30 days",
    "31-60": "31–60 days",
    "61-89": "61+ days",
    over30: "More than 1 month",
    over7: "More than 7 days",
  };
  // The narrowing that came from the tile or bar the user tapped, in their words.
  const presetLabel = (scope) =>
    scope.label ||
    AGE_LABELS[scope.ageSubset] ||
    scope.reasonGroup ||
    (scope.challenge !== "breakdown" && scope.challenge) ||
    scope.department ||
    scope.doctor ||
    "";
  // Owner-approved bands (90+ is Lost).
  const LEAD_AGE_BANDS = [
    ["0-7", "0–7 days"],
    ["8-14", "8–14 days"],
    ["15-30", "15–30 days"],
    ["31-60", "31–60 days"],
    ["61-89", "61+ days"],
    ["over7", "More than 7 days"],
  ];
  // Each list's filters and order, from v21. facet names the server's option list for it.
  const FILTER = {
    ageSubset: {
      label: "Lead Age",
      fixed: [
        ["0-7", "0–7 days"],
        ["8-14", "8–14 days"],
        ["15-30", "15–30 days"],
        ["31-60", "31–60 days"],
        ["61-89", "61+ days"],
        ["stale", "14 days or more"],
      ],
    },
    leadAge: { label: "Lead Age", fixed: LEAD_AGE_BANDS },
    reasonGroup: { label: "Lost Reason", facet: "reason" },
    listDepartment: { label: "Dept", facet: "department" },
    doctor: { label: "Doctor", facet: "doctor" },
    payorName: { label: "Payor", facet: "payor" },
    admissionType: { label: "Admission Type", facet: "admissionType" },
    estimateGiven: { label: "Estimate Given", facet: "estimate" },
    challenge: { label: "Challenge", facet: "challenge" },
    slm: { label: "SLM", facet: "slm" },
    listStatus: { label: "Status", facet: "status" },
    listSource: { label: "Admission Source", facet: "source" },
  };
  const FUNNEL_FILTERS = [
    "leadAge",
    "listDepartment",
    "doctor",
    "payorName",
    "admissionType",
    "estimateGiven",
  ];
  const LIST_FILTERS = {
    pipeline: [
      "ageSubset",
      "payorName",
      "estimateGiven",
      "challenge",
      "listDepartment",
      "doctor",
    ],
    olderOpen: [
      "payorName",
      "estimateGiven",
      "challenge",
      "listDepartment",
      "doctor",
    ],
    lost: [
      "leadAge",
      "reasonGroup",
      "listDepartment",
      "doctor",
      "payorName",
      "admissionType",
    ],
    captured: FUNNEL_FILTERS,
    advised: FUNNEL_FILTERS,
    admitted: FUNNEL_FILTERS,
    recon: ["listSource", "listDepartment", "doctor", "listStatus"],
    billedNotCap: ["listDepartment", "doctor", "payorName"],
    billedVisits: ["listDepartment", "doctor", "payorName"],
    capNotBilled: ["listDepartment", "doctor", "payorName"],
    neverCalled: ["payorName", "leadAge"],
    calls: ["listDepartment", "doctor", "slm", "listStatus"],
    converted: ["listDepartment", "doctor", "slm", "listStatus"],
    opp: ["listStatus", "leadAge", "listDepartment", "doctor", "payorName"],
  };
  const STATUS_LABEL = {
    recon: "Reconcile Audit",
    calls: "Status",
    converted: "Conversion Type",
    opp: "OPP status",
  };
  // The server's own figures for the whole filtered list. A tile with no figure says so.
  const money = (value) =>
    value == null
      ? "Not available"
      : "₹" +
        value.toLocaleString("en-IN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }) +
        " L";
  const byStatus = (name) => (s) => s.byStatus?.[name] ?? 0;
  const LIST_TILES = {
    pipeline: [
      ["Leads in view", (s) => s.total],
      ["Value", (s) => money(s.valueL)],
      ["Aged 14 d or more", (s) => s.aged14, true],
    ],
    olderOpen: [
      ["Leads in view", (s) => s.total],
      ["Value", (s) => money(s.valueL)],
    ],
    lost: [
      ["Lost", (s) => s.total, true],
      [
        "Of advised",
        (s) =>
          s.ofAdvisedPct == null
            ? "Not available"
            : Math.round(s.ofAdvisedPct * 10) / 10 + "%",
        true,
      ],
      ["Value", (s) => money(s.valueL), true],
    ],
    recon: [
      ["Differences", (s) => s.total, true],
      ["Not captured on CarePro", byStatus("Not captured on CarePro"), true],
      ["ER-route", byStatus("ER-route admission")],
      ["Direct / planned", byStatus("Direct / planned admission")],
      [
        "Converted in CRM, no HIS admission",
        byStatus("Converted in CRM, no HIS admission"),
        true,
      ],
    ],
    billedNotCap: [["Billed, not captured", (s) => s.total, true]],
    billedVisits: [["OPD billed", (s) => s.total, true]],
    capNotBilled: [
      ["Captured, not billed", (s) => s.total, true],
      // KPI sheet K06, in rupees.
      [
        "Revenue leakage",
        (s) =>
          s.amount == null
            ? "Not available"
            : "₹" + Math.round(s.amount).toLocaleString("en-IN"),
        true,
      ],
    ],
    neverCalled: [
      ["Never called", (s) => s.total, true],
      ["Value shown", (s) => money(s.valueL)],
    ],
    // The server's call statuses (drill.ts CALL_STATUS); v21's names read 0 on every tile.
    calls: [
      ["Total Advised Leads", (s) => s.total],
      ["Followup Completed", byStatus("Follow-up completed")],
      ["Never Attempted", byStatus("Not attempted"), true],
      ["Attempted, Not Completed", byStatus("Attempted, not completed"), true],
    ],
    converted: [
      ["Inorganic", byStatus("Inorganic")],
      ["Organic", byStatus("Organic")],
    ],
    // D-06: converted is the unit's own mark after advice.
    opp: [
      ["OPP advised", (s) => s.total],
      ["Converted", byStatus("Converted")],
      ["Not converted", byStatus("Not converted"), true],
    ],
  };
  // v21's wording where it names a real action; every other list simply offers Email.
  const SEND_ACTION = {
    lost: {
      label: "✉ Send selected to SPOC",
      action: "lostList",
      needsTicks: true,
    },
    recon: {
      label: "✉ Send to Ops Head — admitted without advice",
      action: "reconList",
    },
    neverCalled: {
      label: "✉ Take action — email list to Ops Head",
      action: "rowEmail",
      rowRecipient: "Operations Head",
    },
  };
  const LIST_ADDED_KEYS = [
    // Read only on the list route: several of the list's own departments or doctors.
    "listDepartments",
    "listDoctors",
    "capturedSource",
    "converted",
    "pageCohort",
    "payorName",
    "admissionType",
    "estimateGiven",
    "leadAge",
    "listDepartment",
    "listStatus",
    "listSource",
    "leadSource",
  ];
  async function drill(kind, scope = {}) {
    if (!me.profile.patientDetail)
      throw new Error("Patient detail is not authorized");
    if (
      ![
        "pipeline",
        "olderOpen",
        "lost",
        "recon",
        "billedNotCap",
        "billedVisits",
        "capNotBilled",
        "neverCalled",
        "calls",
        "converted",
        "opp",
        "billed",
        "captured",
        "advised",
        "admitted",
      ].includes(kind)
    )
      throw new Error("This list isn't available.");
    const filters = actionFilters(kind, scope);
    if (filters.department !== undefined && !filterQuery(filters).has("unit"))
      throw new Error("Choose one authorized unit for department detail");
    // "All units" is every unit in this user's scope; the server enforces it and
    // audits the unit list. Each row names its unit.
    if (
      filters.department !== undefined &&
      !["pipeline", "olderOpen", "lost"].includes(kind)
    )
      throw new Error("This list can't be narrowed to a department.");
    const [heading, subheading] = DRILL_TITLES[kind] ?? ["Patient detail", ""];
    // filters holds scope, so a caller's title and sub are already in it.
    const d = modal(filters.title || heading, filters.sub ?? subheading);
    if (filters.nothingMatches) {
      element("p", "No records for this selection", d);
      return;
    }
    const canAct = me.profile.exportAndEmail && me.profile.role !== "doctor";
    // The Compliance patient list (review 2026-12-01): two lists behind one toggle, Department and
    // Doctor filters only, no unit or payor, and email shaded until it has been tested.
    const plist =
      !!filters.patientList && ["capNotBilled", "billedNotCap"].includes(kind);
    const top = plist ? element("div", null, d, { className: "pl-top" }) : null;
    // Select All means the whole filtered list, not the page that happens to be loaded.
    const ticked = new Set();
    const unticked = new Set();
    let allTicked = false;
    let summary = null;
    const kpis = element("div", null, top || d, { className: "m-kpis" });
    if (plist) {
      const toggle = element("div", null, top, {
        className: "seg pl-toggle",
        role: "group",
      });
      toggle.setAttribute("aria-label", "Which list");
      [
        ["capNotBilled", "Captured, not billed"],
        ["billedNotCap", "Billed, not captured"],
      ].forEach(([k, text]) => {
        const b = element("button", text, toggle, {
          type: "button",
          className: k === kind ? "on" : "pl-off",
        });
        b.setAttribute("aria-pressed", String(k === kind));
        if (k !== kind) b.onclick = () => drill(k, scope).catch(fail);
      });
    }
    // Every tile write goes through here, so a missing figure always reads calm (octa-na).
    const setTile = (el, t) => {
      el.textContent = t;
      el.classList?.toggle?.("octa-na", t === "Not available");
    };
    const tile = (label, hot) => {
      const k = element("div", null, kpis, {
        className: hot ? "mk hot" : "mk",
      });
      const value = element("div", "…", k, { className: "v" });
      element("div", label, k, { className: "l" });
      return value;
    };
    const PLIST_TILES = {
      capNotBilled: [
        ["Captured, not billed", (s) => s.total, true],
        [
          "Revenue leakage",
          (s) => {
            const v =
              typeof window.standardLeakage === "function"
                ? window.standardLeakage(s)
                : null;
            return v == null
              ? "Not available"
              : "₹" + Math.round(v).toLocaleString("en-IN");
          },
          true,
        ],
      ],
      billedNotCap: [["Billed, not captured", (s) => s.total, true]],
    };
    const tiles = (
      (plist && PLIST_TILES[kind]) ||
      LIST_TILES[kind] || [["Leads in view", (s) => s.total]]
    ).map(([label, read, hot]) => ({ value: tile(label, hot), read }));
    const chosen = canAct && !plist ? tile("Selected") : null;
    if (chosen) chosen.textContent = "0";
    const unpricedNote = element("div", "", d, { className: "m-sub" });
    const listStamp = element("div", "", d, {
      className: "m-sub",
      id: "octa-list-stamp",
    });
    const preset = presetLabel(scope);
    if (preset && !scope.fromDoctorPage) {
      const chip = element("div", null, d, { className: "preset-chip" });
      element("span", "Showing: ", chip);
      element("b", preset, chip);
      element("span", " · ", chip);
      element("span", "clear filter ✕", chip, {
        className: "preset-clear",
        onclick: () =>
          drill(kind, scope.unit ? { unit: scope.unit } : {}).catch(fail),
      });
    }
    const bar = element("div", null, d, { className: "stale-filters" });
    const controls = [];
    const fills = [];
    let seenRows = [];
    let shown = null;
    let generation = 0;
    const exportStatus = element("p", "", d, { role: "alert" });
    const refresh = () => {
      generation++;
      emailUnitForm?.remove?.();
      ticked.clear();
      unticked.clear();
      allTicked = false;
      summary = null;
      body.replaceChildren();
      shown = null;
      seenRows = [];
      pageNo = 1;
      exportStatus.textContent = "";
      loadSummary();
      load();
    };
    const baseUnit = filters.unit;
    const basePayor = filters.payor || "All";
    // One labelled select. The filter it sets is the server's own, so Download and Email follow it.
    const selectFilter = (key, label, fixed, facet, change) => {
      const shell = element("label", label, bar, { className: "sf" });
      const select = element("select", null, shell);
      select.setAttribute("aria-label", label);
      const add = (value, text) => element("option", text, select, { value });
      add("", "All");
      (fixed || []).forEach(([value, text]) => add(value, text));
      const current = () =>
        key === "unit"
          ? (filterQuery(filters).get("unit") ?? "")
          : filters[key];
      if (current()) {
        if (!(fixed || []).some(([value]) => value === current()))
          add(current(), AGE_LABELS[current()] || String(current()));
        select.value = current();
      }
      select.onchange = () => {
        if (change) change(select.value);
        else if (select.value) filters[key] = select.value;
        else delete filters[key];
        refresh();
      };
      controls.push(select);
      if (facet)
        fills.push((options) => {
          const list = options?.[facet];
          if (!Array.isArray(list)) return;
          const known = new Set((fixed || []).map(([value]) => value));
          // The select in use keeps its choices, so the user can change it without clearing first.
          const keep = select.value
            ? [...select.options].map((o) => o.value)
            : [];
          const next = [...new Set([...list, ...keep.filter(Boolean)])].sort(
            (a, b) => String(a).localeCompare(String(b)),
          );
          const value = select.value;
          select.replaceChildren();
          add("", "All");
          (fixed || []).forEach(([v, text]) => add(v, text));
          next
            .filter((v) => !known.has(v))
            .forEach((v) =>
              add(
                v,
                key === "unit"
                  ? (me.units.find((u) => u.key === v)?.label ?? v)
                  : String(v),
              ),
            );
          select.value = value;
        });
      return select;
    };
    // Under All units the list can narrow to one, which is also what its Email needs.
    if (!plist && !filterQuery(filters).has("unit") && me.units.length > 1)
      selectFilter("unit", "Unit", null, "unit", (value) => {
        filters.unit = value || baseUnit;
      });
    // Several at once, with search from the first letter: the value is a JSON list.
    const chips = plist
      ? element("div", null, d, { className: "filter-chips pl-chips" })
      : null;
    const chipSyncs = [];
    const syncChips = () => {
      if (!chips) return;
      chips.replaceChildren();
      chipSyncs.forEach((f) => f());
    };
    const multiFilter = (key, label, facet) => {
      const shell = element("div", null, bar, { className: "sf ms-sf" });
      element("span", label, shell, { className: "ms-l" });
      const btn = element("button", "All ▾", shell, {
        type: "button",
        className: "gf-sel",
      });
      btn.setAttribute("aria-expanded", "false");
      const panel = element("div", null, shell, { className: "dept-panel" });
      panel.style.display = "none";
      let options = [];
      const chosenList = () => {
        try {
          const v = JSON.parse(filters[key] || "[]");
          return Array.isArray(v) ? v : [];
        } catch {
          return [];
        }
      };
      const setList = (list) => {
        if (list.length) filters[key] = JSON.stringify(list);
        else delete filters[key];
        sync();
        refresh();
      };
      const sync = () => {
        const c = chosenList();
        btn.textContent =
          (c.length > 1 ? c.length + " selected" : c[0] || "All") + " ▾";
        syncChips();
      };
      chipSyncs.push(() =>
        chosenList().forEach((v) => {
          const chip = element("span", String(v), chips, {
            className: "fchip",
          });
          element("button", "×", chip, {
            type: "button",
            className: "fchip-x",
            onclick: () => setList(chosenList().filter((x) => x !== v)),
          }).setAttribute("aria-label", "Remove " + v);
        }),
      );
      const close = () => {
        panel.style.display = "none";
        btn.setAttribute("aria-expanded", "false");
      };
      btn.onclick = () => {
        if (panel.style.display !== "none") return close();
        panel.style.display = "";
        btn.setAttribute("aria-expanded", "true");
        panel.replaceChildren();
        const ticked = new Set(chosenList());
        const search = element("input", null, panel, {
          type: "search",
          className: "gf-sel ms-search",
          placeholder: "Search",
        });
        search.setAttribute("aria-label", "Search " + label);
        const row = element("div", null, panel, { className: "dp-row" });
        const list = element("div", null, panel, { className: "dept-list" });
        const boxes = options.map((name) => {
          const l = element("label", null, list);
          const box = element("input", null, l, {
            type: "checkbox",
            value: name,
            checked: ticked.has(name),
          });
          l.append(" " + name);
          return [l, box];
        });
        if (!boxes.length)
          element("span", "Nothing to choose yet", list, { className: "note" });
        search.oninput = () => {
          const q = search.value.trim().toLowerCase();
          boxes.forEach(([l]) => {
            l.hidden = !!q && !l.textContent.toLowerCase().includes(q);
          });
        };
        const tickAll = (on) =>
          boxes.forEach(([l, box]) => {
            if (!l.hidden) box.checked = on;
          });
        element("button", "Select all", row, {
          type: "button",
          className: "mx-action",
          onclick: () => tickAll(true),
        });
        element("button", "Clear", row, {
          type: "button",
          className: "mx-action",
          onclick: () => tickAll(false),
        });
        const foot = element("div", null, panel, { className: "dp-row" });
        element("button", "Apply", foot, {
          type: "button",
          className: "btn",
          onclick: () => {
            const picked = boxes
              .filter(([, box]) => box.checked)
              .map(([, box]) => box.value);
            close();
            setList(picked.length === options.length ? [] : picked);
          },
        });
        element("button", "Close", foot, {
          type: "button",
          className: "mx-action",
          onclick: close,
        });
        search.focus?.();
      };
      controls.push(btn);
      fills.push((opts) => {
        const listed = opts?.[facet];
        if (!Array.isArray(listed)) return;
        options = [...new Set([...listed, ...chosenList()])]
          .filter((v) => v != null && v !== "")
          .map(String)
          .sort((a, b) => a.localeCompare(b));
      });
      sync();
    };
    if (plist) {
      multiFilter("listDepartments", "Department", "department");
      multiFilter("listDoctors", "Doctor", "doctor");
    }
    (plist ? [] : (LIST_FILTERS[kind] ?? [])).forEach((key) => {
      const spec = FILTER[key];
      // A patient's doctor is bound by sign-in; a tile's preset shows in its chip.
      if (key === "doctor" && me.profile.role === "doctor") return;
      if (
        key === "listDepartment" &&
        (filters.department !== undefined || filters.deptLabel)
      )
        return;
      if (key === "doctor" && filters.doctorLabel) return;
      if (filters[key] && !spec.fixed) return;
      if (key === "payorName") {
        // CTI / Non-CTI groups stay off until the payor mapping exists (octa-app PAYOR_GROUPS_READY).
        const groups =
          basePayor === "All" && window.OCTA_PAYOR_GROUPS_READY !== false
            ? [
                ["group:CTI", "CTI"],
                ["group:Non-CTI", "Non-CTI"],
              ]
            : [];
        selectFilter(key, spec.label, groups, spec.facet, (value) => {
          filters.payor = value.startsWith("group:")
            ? value.slice("group:".length)
            : basePayor;
          if (value && !value.startsWith("group:")) filters.payorName = value;
          else delete filters.payorName;
        });
        return;
      }
      selectFilter(
        key,
        (key === "listStatus" && STATUS_LABEL[kind]) || spec.label,
        spec.fixed,
        spec.facet,
      );
    });
    const selectionCount = () => {
      const rowsWith = (set) =>
        seenRows.filter((row) => set.has(row.uhid)).length;
      if (!allTicked) return rowsWith(ticked);
      return (summary?.total ?? seenRows.length) - rowsWith(unticked);
    };
    const selectionFields = () =>
      allTicked
        ? unticked.size
          ? { exceptUhids: [...unticked] }
          : {}
        : ticked.size
          ? { uhids: [...ticked] }
          : {};
    const send =
      SEND_ACTION[filters.emailAs === "hco" ? "" : kind] ||
      (filters.emailAs === "hco"
        ? { label: "✉ Email selected list to HCO", action: "hco" }
        : null);
    let emailButton;
    let downloadButton;
    let emailUnitForm;
    const syncChosen = () => {
      if (chosen) chosen.textContent = String(selectionCount());
      if (emailButton && plist) {
        emailButton.textContent = "✉ Email · coming soon";
        emailButton.disabled = true;
        return;
      }
      if (emailButton)
        emailButton.textContent =
          allTicked || ticked.size
            ? "Email selected (" + selectionCount() + ")"
            : (send?.label ?? "Email");
    };
    const setActionsReady = (ready) => {
      [emailButton, downloadButton].forEach((button) => {
        if (button)
          button.disabled = !ready || (plist && button === emailButton);
      });
    };
    const plainWhy = (e) => {
      if (e.status === 401) return "Session expired. Sign in again.";
      return e.code === "source_unavailable" && LIST_WHY[kind]
        ? LIST_WHY[kind]
        : e.message;
    };
    // The composer writes for one unit. Under All units that is the one the rows belong to.
    const emailUnit = () => {
      const named = filterQuery(filters).get("unit");
      if (named) return named;
      const units = new Set(
        allTicked
          ? (summary?.options?.unit ?? seenRows.map((row) => row.unitKey))
          : (ticked.size
              ? seenRows.filter((row) => ticked.has(row.uhid))
              : seenRows
            ).map((row) => row.unitKey),
      );
      // Rows not loaded yet can hold other units: only the server's list settles an unticked list.
      const settled =
        allTicked || ticked.size
          ? units
          : new Set(summary?.options?.unit ?? []);
      return settled.size === 1 ? [...settled][0] : null;
    };
    if (canAct) {
      // G9: this exact list, drafted for the sender to review. Nothing goes without Send.
      // Not for an SLM-narrowed list: rows reach an SLM only through the Settings mapping.
      // Both actions in one group at the end of the filter row: Download outlined, Email filled.
      const listActions = element("div", null, bar, {
        className: "list-actions",
      });
      downloadButton = element("button", "Download Excel", listActions, {
        type: "button",
        className: "btn-secondary",
      });
      emailButton = element("button", send?.label ?? "Email", listActions, {
        type: "button",
        className: "btn-primary",
        hidden: !!filters.slm,
        ...(plist
          ? { title: "Email is switched on once it has been tested" }
          : {}),
        onclick: () => {
          exportStatus.textContent = "";
          if (send?.needsTicks && !allTicked && !ticked.size) {
            exportStatus.textContent = "Select at least one lead to send.";
            return;
          }
          const chosenFields = selectionFields();
          const composeFor = (unit) =>
            composeAction(
              send?.action ?? (kind === "lost" ? "lostList" : "rowEmail"),
              {
                kind,
                unit,
                scope: { ...filters, unit },
                ...(send?.rowRecipient
                  ? { rowRecipient: send.rowRecipient }
                  : {}),
                ...chosenFields,
              },
            ).catch((e) => {
              exportStatus.textContent = plainWhy(e);
              fail(e);
            });
          const unit = emailUnit();
          if (unit) return composeFor(unit);
          // An email is written for one unit. The list's own units are the choice.
          const held = summary?.options?.unit?.length
            ? summary.options.unit
            : [...new Set(seenRows.map((row) => row.unitKey))];
          emailUnitForm?.remove?.();
          const form = element("form", null, bar);
          emailUnitForm = form;
          const shell = element("label", "An email goes to one unit: ", form);
          const pick = element("select", null, shell);
          pick.setAttribute("aria-label", "Unit for this email");
          held.forEach((key) =>
            element(
              "option",
              me.units.find((u) => u.key === key)?.label ?? key,
              pick,
              { value: key },
            ),
          );
          element("button", "Continue", form, { type: "submit" });
          // The open list keeps its filters. A ticked row in another unit isn't dropped unsaid.
          const outside = () =>
            ticked.size
              ? seenRows.filter(
                  (row) => ticked.has(row.uhid) && row.unitKey !== pick.value,
                ).length
              : 0;
          let warned = null;
          form.onsubmit = (event) => {
            event.preventDefault();
            const left = outside();
            if (left && warned !== pick.value) {
              warned = pick.value;
              exportStatus.textContent =
                left +
                (left === 1 ? " ticked lead is" : " ticked leads are") +
                " in another unit and won't be in this email. Continue to send the rest, or choose another unit.";
              return;
            }
            return composeFor(pick.value);
          };
        },
      });
      downloadButton.onclick = () =>
        exportView(kind, filters, "xlsx", selectionFields()).catch((e) => {
          exportStatus.textContent = plainWhy(e);
          fail({ ...e, message: plainWhy(e), status: e.status });
        });
      setActionsReady(false);
    }
    const body = element("div", null, d, { className: "tbl-wrap octa-list" }),
      count = element("div", "", d, { className: "ch-sub" }),
      next = element("button", "Load more", d, { type: "button" });
    let pageNo = 1,
      busy = false;
    const tickOf = canAct
      ? {
          key: (row) => row.uhid,
          has: (id) => (allTicked ? !unticked.has(id) : ticked.has(id)),
          allOn: () => allTicked && !unticked.size,
          set: (id, on) => {
            if (allTicked) {
              if (on) unticked.delete(id);
              else unticked.add(id);
            } else if (on) ticked.add(id);
            else ticked.delete(id);
            syncChosen();
          },
          setAll: (on) => {
            allTicked = on;
            ticked.clear();
            unticked.clear();
            syncChosen();
          },
        }
      : undefined;
    const sort = {
      by: null,
      dir: "desc",
      choose: (key) => {
        sort.dir = sort.by === key && sort.dir === "desc" ? "asc" : "desc";
        sort.by = key;
        generation++;
        body.replaceChildren();
        shown = null;
        seenRows = [];
        pageNo = 1;
        load();
      },
    };
    const query = (extra) => {
      const q = filterQuery(filters);
      if (filters.ageSubset) q.set("ageSubset", filters.ageSubset);
      if (filters.doctor) q.set("doctor", filters.doctor);
      if (filters.department !== undefined)
        q.set("department", filters.department);
      if (filters.reasonGroup) q.set("reasonGroup", filters.reasonGroup);
      if (filters.challenge) q.set("challenge", filters.challenge);
      if (filters.procedure) q.set("procedure", filters.procedure);
      for (const key of [
        "deptLabel",
        "doctorLabel",
        "deptLabels",
        "doctorLabels",
        "listDepartments",
        "listDoctors",
        "slm",
        "service",
        "adviceFlag",
        ...LIST_ADDED_KEYS,
      ])
        if (filters[key]) q.set(key, filters[key]);
      Object.entries(extra).forEach(([key, value]) => q.set(key, value));
      return q;
    };
    const showTiles = () => {
      if (summary)
        tiles.forEach(({ value, read }) => {
          const v = read(summary);
          // A field the server left out is Not available, never "undefined"; counts group en-IN.
          setTile(
            value,
            v === null || v === undefined || Number.isNaN(v)
              ? "Not available"
              : typeof v === "number"
                ? v.toLocaleString("en-IN")
                : String(v),
          );
        });
      unpricedNote.textContent =
        summary?.unpriced > 0
          ? summary.unpriced +
            (summary.unpriced === 1 ? " lead has" : " leads have") +
            " no ARPD price, so Value counts priced leads only."
          : "";
      syncChosen();
      showCount();
    };
    const showCount = () => {
      if (!seenRows.length) {
        count.textContent = "";
        return;
      }
      count.textContent =
        "Showing " +
        seenRows.length.toLocaleString("en-IN") +
        (summary && typeof summary.total === "number"
          ? " of " + summary.total.toLocaleString("en-IN")
          : next.hidden
            ? ""
            : "+");
    };
    // Tiles and dropdowns: one read of the same list. Rows don't wait for it, nor fail with it.
    const loadSummary = async () => {
      const mine = generation;
      try {
        const r = await request(
          api +
            "/list/" +
            encodeURIComponent(kind) +
            "?" +
            query({ view: "summary" }),
        );
        if (mine !== generation) return;
        if (r?.leadSource)
          if (!plist)
            listStamp.textContent = window.octaLeadStamp?.(r.leadSource) || "";
        if (r?.summary) {
          summary = r.summary;
          fills.forEach((fill) => fill(r.options));
          showTiles();
        } else if (r?.status === "source_unavailable") {
          tiles.forEach(({ value }) => {
            setTile(value, "Not available");
          });
        }
      } catch {
        if (mine === generation)
          tiles.forEach(({ value }) => {
            if (value.textContent === "…") setTile(value, "Not available");
          });
      }
    };
    const load = async () => {
      if (busy) return;
      busy = true;
      next.disabled = true;
      const mine = generation;
      controls.forEach((c) => (c.disabled = true));
      syncChosen();
      try {
        const q = query({ page: String(pageNo), pageSize: "100" });
        if (sort.by) {
          q.set("sortBy", sort.by);
          q.set("sortDir", sort.dir);
        }
        const needsListRoute =
          sort.by || LIST_ADDED_KEYS.some((key) => filters[key]);
        const r = await request(
          api +
            (needsListRoute ? "/list/" : "/drill/") +
            encodeURIComponent(kind) +
            "?" +
            q,
        );
        if (mine !== generation) return;
        if (r.status === "source_unavailable") {
          // A read that failed or ran out of time is not a mapping gap: say so and offer Retry
          // (owner report 2026-12-07: on a busy cluster every list read was cut off).
          const busyRead = r.reason === LIST_READ_REASON;
          element(
            "div",
            r.reason === "No billing source for this unit"
              ? "Not available because this unit has no billing feed."
              : busyRead
                ? LIST_BUSY
                : LIST_WHY[kind] || LIST_READ_FAILED,
            body,
            { className: "no-access" },
          );
          if (busyRead)
            element("button", "Retry", body, {
              type: "button",
              className: "mx-action list-retry",
              onclick: refresh,
            });
          // Server reasons name source mappings: Admin reads them, nobody else.
          if (me.profile.admin && r.reason)
            element("div", "Source detail: " + r.reason, body, {
              className: "m-sub",
            });
          tiles.forEach(({ value }) => {
            setTile(value, "Not available");
          });
          next.hidden = true;
          setActionsReady(false);
          return;
        }
        if (
          !Array.isArray(r.rows) ||
          r.page !== pageNo ||
          r.pageSize !== 100 ||
          typeof r.hasMore !== "boolean"
        )
          throw new Error(LIST_READ_FAILED);
        setActionsReady(true);
        if (r.leadSource)
          if (!plist)
            listStamp.textContent = window.octaLeadStamp?.(r.leadSource) || "";
        if (r.status === "partial")
          exportStatus.textContent =
            "Some patient details are not available for this list.";
        const followUp =
          me.profile.exportAndEmail &&
          me.profile.role !== "doctor" &&
          ["pipeline", "olderOpen"].includes(kind)
            ? (row, cell) =>
                element("button", "Ask for follow-up", cell, {
                  type: "button",
                  onclick: () =>
                    Promise.resolve(
                      window.askFollowUp(
                        row.department,
                        row.doctor,
                        row.unitKey,
                        row.uhid,
                      ),
                    ).catch(fail),
                })
            : undefined;
        if (shown) shown.append(r.rows);
        else shown = table(body, r.columns, r.rows, followUp, tickOf, sort);
        seenRows = seenRows.concat(r.rows);
        pageNo++;
        next.hidden = !r.hasMore;
        // Until the server's tiles arrive, say only what the rows prove.
        if (!summary) {
          const more = r.hasMore ? "+" : "";
          tiles.forEach(({ value, read }, i) => {
            if (i === 0 && !["Value"].includes(read.name))
              setTile(value, String(seenRows.length) + more);
          });
        }
        showCount();
        syncChosen();
      } catch (e) {
        if (mine === generation)
          element(
            "p",
            e.status === 403
              ? "You don't have access to this list."
              : e.status === 401
                ? "Session expired. Sign in again."
                : LIST_READ_FAILED,
            body,
          );
        if (mine === generation) {
          // A failed read leaves no loading marks, no Load more and no actions on an empty list.
          tiles.forEach(({ value }) => {
            if (value.textContent === "…") setTile(value, "Not available");
          });
          next.hidden = true;
          if (!seenRows.length) setActionsReady(false);
        }
      } finally {
        busy = false;
        next.disabled = false;
        controls.forEach((c) => (c.disabled = false));
        // A filter changed while this page was on its way: read for the filter now in force.
        if (mine !== generation) load();
      }
    };
    next.onclick = load;
    // Rows show as soon as they arrive; the list has opened once both reads have answered.
    await Promise.all([loadSummary(), load()]);
  }
  const LIST_SORT_KEYS = [
    "date",
    "uhid",
    "name",
    "unit",
    "department",
    "doctor",
    "slm",
    "payor",
    "leadAge",
    "estimate",
    "reason",
    "status",
    "lastActivity",
    "remarks",
    "nextFollowUp",
  ];
  // One table for the list: later pages append to it. Returns null when empty.
  function table(parent, columns, rows, rowAction, tick, sort) {
    if (!rows.length) {
      element("p", "Nothing here", parent);
      return null;
    }
    const keys =
      Array.isArray(columns) && columns.length
        ? columns
        : Array.isArray(rows[0])
          ? rows[0].map((_, i) => "Column " + (i + 1))
          : Object.keys(rows[0]);
    const t = element("table", null, parent);
    t.className = "data-table";
    const h = element("tr", null, element("thead", null, t));
    const boxes = [];
    if (tick) {
      const all = element("input", null, element("th", null, h), {
        type: "checkbox",
        checked: !!tick.allOn?.(),
        onchange: () => {
          tick.setAll(all.checked);
          boxes.forEach(({ id, box }) => {
            box.checked = tick.has(id);
          });
        },
      });
      all.setAttribute("aria-label", "Select all");
    }
    keys.forEach((k) => {
      const key = typeof k === "string" ? k : k.key;
      const th = element("th", typeof k === "string" ? k : k.label, h);
      // The server sorts the whole list; the page-wide sort would reorder only what is loaded.
      if (!sort || !LIST_SORT_KEYS.includes(key)) return;
      th.setAttribute("onclick", "return false");
      th.className = "sortable";
      element(
        "span",
        sort.by === key ? (sort.dir === "asc" ? " ▲" : " ▼") : " ⇅",
        th,
        { className: "sort-ar" },
      );
      th.onclick = () => sort.choose(key);
    });
    if (rowAction) element("th", "", h);
    const b = element("tbody", null, t);
    const DATES = ["date", "lastActivity", "nextFollowUp"];
    // Numbers right-aligned; long text wraps instead of widening the table.
    const NUMBER_KEYS = ["leadAge", "estimate", "amount", "value", "calls"];
    const WRAP_KEYS = [
      "name",
      "patient",
      "remarks",
      "reason",
      "payor",
      "unit",
      "department",
      "doctor",
    ];
    const append = (list) =>
      list.forEach((row) => {
        const tr = element("tr", null, b);
        if (tick) {
          const cell = element("td", null, tr);
          const id = tick.key(row);
          if (id != null) {
            const box = element("input", null, cell, {
              type: "checkbox",
              checked: tick.has(id),
            });
            box.setAttribute("aria-label", "Select " + id);
            // One patient can hold several rows: a tick is for the patient.
            box.onchange = () => {
              tick.set(id, box.checked);
              boxes.forEach((other) => {
                if (other.id === id) other.box.checked = box.checked;
              });
            };
            boxes.push({ id, box });
          }
        }
        keys.forEach((k, i) => {
          const key = typeof k === "string" ? k : k.key;
          const value = Array.isArray(row)
            ? row[i]
            : (row[key] ?? "Not available");
          element(
            "td",
            DATES.includes(key) && window.octaDay
              ? window.octaDay(value)
              : value,
            tr,
            key === "uhid"
              ? { className: "mono" }
              : NUMBER_KEYS.includes(key)
                ? { className: "num" }
                : WRAP_KEYS.includes(key)
                  ? { className: "wrap-text" }
                  : {},
          );
        });
        if (rowAction) rowAction(row, element("td", null, tr));
      });
    append(rows);
    return { append };
  }
  // The lists a Doctor page opens, each the server's own list narrowed to this doctor.
  const DOCTOR_LISTS = [
    ["pipeline", "Open cases, as on today"],
    ["captured", "Captured prescriptions"],
    ["advised", "Advised patients"],
    ["admitted", "Converted patients"],
    ["lost", "Lost leads"],
  ];
  // Filters on other pages stay in their hidden selects. None of them is shown here, so none applies.
  const DOCTOR_PAGE_CLEARS = {
    deptLabel: "",
    slm: "",
    age: "",
    challenge: "",
    payorDetail: "",
    estimate: "",
  };
  /**
   * Everyone else arrives by a page table's doctor name, which is the table's label. A doctor's own
   * sign-in sends no name at all: the server binds him, and no request can reach a colleague.
   */
  const doctorListScope = (unitKey, name, title, sub, extra = {}) => ({
    ...DOCTOR_PAGE_CLEARS,
    unit: unitKey,
    casemix: "All", // Hidden on this page, so never applied (PRD).
    // The server resolves the name with the same keys as this page's figures.
    ...(me.profile.role === "doctor"
      ? {}
      : { doctor: name, fromDoctorPage: true }),
    title,
    sub,
    ...extra,
  });
  // The figures the Compliance page's doctor row shows, for the same dates, summed over departments.
  // Null when the table has no row for him: that is not a zero.
  async function doctorCompliance(unit, name) {
    void name;
    return unit.compliance ?? null;
  }
  async function doctor(name, options) {
    const v =
      document.getElementById("view-doctor") ||
      element("section", null, document.querySelector("main") || page, {
        id: "view-doctor",
        className: "view",
      });
    window.OCTA_RENDER.selectView("doctor", options);
    v.replaceChildren();
    // PRD: the Doctor page has neither a Unit nor a Case Mix filter, and a
    // filter that is hidden is never applied.
    for (const id of ["gf-unit", "gf-casemix"]) {
      const hidden = document.getElementById(id);
      if (hidden) hidden.style.display = "none";
    }
    const secTitle = (text, tag = "h2") => {
      const row = element("div", null, v, { className: "sec-title" });
      element(tag, text, row);
      element("div", null, row, { className: "rule" });
    };
    secTitle("Doctor");
    if (me.profile.role !== "doctor" && !name) {
      element("p", "Enter a doctor name to request authorized data.", v);
      const input = element("input", null, v, {
        type: "text",
        className: "gf-sel",
      });
      input.setAttribute("aria-label", "Doctor name");
      element("button", "Load doctor", v, {
        onclick: () => doctor(input.value.trim()),
      });
      return;
    }
    element("p", "Loading…", v);
    try {
      const q = filterQuery({
        ...window.OCTA_RENDER.filters(),
        casemix: "All",
      });
      if (me.profile.role !== "doctor") q.set("name", name);
      const r = await request(api + "/doctor?" + q);
      v.replaceChildren();
      const NA = "Not available";
      const single = r.units?.length === 1;
      const shownName = r.name || me.profile.doctorName;
      secTitle(shownName + (single ? " · " + r.units[0].name : ""));
      if (!Array.isArray(r.units)) throw new Error("Doctor data unavailable");
      if (r.status === "no_match") {
        element(
          "p",
          "No doctor goes by this name in your units. Check the spelling, or open the doctor from a page table.",
          v,
        );
        return;
      }
      if (r.status === "source_unavailable")
        element(
          "p",
          "Doctor data is not available right now because the source couldn't be read.",
          v,
        );
      const percent = (m) =>
        m?.value == null ? NA : Number(m.value).toFixed(2) + "%";
      const count = (m) =>
        m?.value == null ? NA : Number(m.value).toLocaleString("en-IN");
      // Why a figure is missing, in words for every role. Server reasons name source mappings:
      // Admin reads them too, on their own line.
      // The tile already says Not available, so the note says only why.
      const records = (what) =>
        "This doctor's " + what + " aren't available for these dates.";
      const DOCTOR_WHY = {
        D1: records("OP visit records"),
        D2: records("admission records"),
        D3: records("lead records"),
        D4: "This doctor's open leads couldn't be read.",
        D5: "Advised procedures are recorded as unnamed service codes, which can't be matched to billing.",
        D6: records("lead records"),
        D7: "This doctor's specialty peers in your units couldn't be compared for these dates (fewer than 2 doctors, or the read failed).",
        D8: records("Pharmacy billing records"),
        D9: records("PET billing records"),
        D10: records("CT billing records"),
        D11: records("MRI billing records"),
      };
      const why = (id, m) => {
        const missing =
          id === "D4" ? m?.value?.volume == null : m?.value == null;
        if (!missing) return undefined;
        return DOCTOR_WHY[id];
      };
      // Admin's source detail sits behind an (i) marker, never inline.
      const sourceTip = (holder, m) => {
        if (!me.profile.admin || !m?.reason || m?.value != null) return;
        const tip = element("span", "i", holder, { className: "info" });
        tip.tabIndex = 0;
        tip.dataset.tip = "Source detail: " + m.reason;
        tip.title = "Source detail: " + m.reason;
        tip.style.marginLeft = "6px";
      };
      const card = (parent, label, value, note, m) => {
        const c = element("div", null, parent, { className: "doc-tile" });
        const k = element("div", label, c, { className: "dt-k" });
        sourceTip(k, m);
        c.figure = element("div", value, c, {
          className: value === NA ? "dt-v dt-na" : "dt-v",
        });
        c.note = element("div", note || "", c, { className: "dt-s" });
        return c;
      };
      const opLabel = (service) =>
        (r.base === "op" ? "OP to " : "Advised to ") + service;
      for (const unit of r.units) {
        if (!single) secTitle(unit.name, "h3");
        const m = unit.metrics || {};
        const grid = element("div", null, v, { className: "doc-grid" });
        card(grid, "OP consults", count(m.D1), why("D1", m.D1), m.D1);
        card(grid, "Advised", percent(m.D3), why("D3", m.D3), m.D3);
        card(grid, opLabel("IP"), percent(m.D2), why("D2", m.D2), m.D2);
        // Services wait for their release (owner decision 2026-12-05, octa-app.js SERVICES_RELEASED):
        // their cards stay, reading "Available in the next release".
        const released = window.OCTA_SERVICES_RELEASED !== false;
        const later = "Available in the next release";
        // PET hides where the hospital does not offer it (PRD Doctor page).
        const services = [
          ...(m.D9 ? [["PET", "D9"]] : []),
          ["CT", "D10"],
          ["MRI", "D11"],
          ["Pharmacy", "D8"],
        ];
        for (const [label, id] of services) {
          if (released)
            card(grid, opLabel(label), percent(m[id]), why(id, m[id]), m[id]);
          else card(grid, opLabel(label), later, "", m[id]);
        }
        const lostCard = card(
          grid,
          "Lost leads",
          count(m.D6),
          why("D6", m.D6),
          m.D6,
        );
        // Same as the other tiles with a list behind them.
        element("button", "View lost leads →", lostCard, {
          type: "button",
          onclick: () =>
            drill(
              "lost",
              doctorListScope(
                unit.key,
                shownName,
                "Lost leads — " + shownName,
                "This doctor's leads closed as lost",
              ),
            ).catch(fail),
        });
        // Group average only: no colleague names, no position. Spec E hides it under two doctors.
        if (!/fewer than two/i.test(m.D7?.reason ?? "")) {
          const compare = element("div", null, v, { className: "doc-cmp" });
          element("b", "How You Compare", compare);
          if (m.D7?.value == null)
            sourceTip(
              element("div", why("D7", m.D7), compare, { className: "doc-na" }),
              m.D7,
            );
          else
            element(
              "div",
              opLabel("IP") +
                ": " +
                percent(m.D2) +
                ". Same specialty, across your units: " +
                percent(m.D7) +
                ".",
              compare,
            );
        }
        secTitle("Procedure Mix — advised vs completed");
        // Its own frame, so a phone scrolls the table and not the page.
        const mixFrame = element("div", null, v);
        mixFrame.style.overflowX = "auto";
        // SOURCE SLOT, Procedure Mix: the one place to add it. No advice-to-billing service mapping is
        // validated (metric D5), so the server sends procedureMix: null and this row says so. When it
        // sends [{ unitKey, procedure, advised, completed }], each row opens the patients behind it.
        // Completed counts inside the unit's service window after advice, 7 days by default
        // (Purnika sign-off item 5, which answers OPEN-4).
        const mixRows = Array.isArray(r.procedureMix)
          ? r.procedureMix.filter((row) => row.unitKey === unit.key)
          : null;
        // No rows: one plain sentence, no empty table under sortable headings.
        let mixBody = null;
        if (mixRows?.length) {
          const mix = element("table", null, mixFrame, { className: "tbl" });
          const head = element("tr", null, element("thead", null, mix));
          ["Procedure", "Advised", "Completed", "Completed %"].forEach((h) =>
            element("th", h, head),
          );
          mixBody = element("tbody", null, mix);
        }
        if (mixRows === null)
          sourceTip(
            element("div", why("D5", m.D5), mixFrame, {
              className: "doc-na doc-na-block",
            }),
            m.D5,
          );
        else if (!mixRows.length)
          element("div", "Nothing here for these dates.", mixFrame, {
            className: "doc-na doc-na-block",
          });
        else
          mixRows.forEach((row) => {
            const tr = element("tr", null, mixBody, {
              onclick: () =>
                drill(
                  "advised",
                  doctorListScope(
                    unit.key,
                    shownName,
                    row.procedure + " — " + shownName,
                    "Patients advised this procedure",
                    { service: row.procedure },
                  ),
                ).catch(fail),
            });
            tr.style.cursor = "pointer";
            element("td", row.procedure, tr);
            element("td", count({ value: row.advised }), tr);
            element("td", count({ value: row.completed }), tr);
            element(
              "td",
              row.advised
                ? ((row.completed / row.advised) * 100).toFixed(2) + "%"
                : NA,
              tr,
            );
          });
        const lower = element("div", null, v, {
          className: "doc-grid doc-lower",
        });
        const pipelineCard = card(
          lower,
          "Open pipeline, as on today",
          m.D4?.value?.volume == null
            ? NA
            : Number(m.D4.value.volume).toLocaleString("en-IN"),
          why("D4", m.D4),
          m.D4?.value?.volume == null ? { reason: m.D4?.reason } : null,
        );
        const open = (kind, label, title, sub) =>
          element("button", label, pipelineCard, {
            type: "button",
            onclick: () =>
              drill(
                kind,
                doctorListScope(unit.key, shownName, title, sub),
              ).catch(fail),
          });
        open(
          "pipeline",
          "View open cases →",
          "Open cases — " + shownName,
          "As on today, under 90 days",
        );
        const complianceCard = card(lower, "Prescription compliance", "…", "");
        element("button", "View missed prescriptions →", complianceCard, {
          type: "button",
          onclick: () =>
            drill(
              "billedNotCap",
              doctorListScope(
                unit.key,
                shownName,
                "Missed prescriptions — " + shownName,
                "This doctor's OPD visits billed with no prescription captured",
              ),
            ).catch(fail),
        });
        const paintCompliance = (figures) => {
          // Billed visits with a matching capture ÷ billed (review 2026-12-01): never over 100%.
          const ok = figures?.billed && Number.isFinite(figures?.matched);
          complianceCard.figure.textContent = ok
            ? // 2 dp, as every percentage in the app (octaPctText).
              ((figures.matched / figures.billed) * 100).toLocaleString(
                "en-IN",
                { minimumFractionDigits: 2, maximumFractionDigits: 2 },
              ) + "%"
            : NA;
          complianceCard.figure.className = ok ? "dt-v" : "dt-v dt-na";
          complianceCard.note.textContent = ok
            ? figures.matched.toLocaleString("en-IN") +
              " of " +
              figures.billed.toLocaleString("en-IN") +
              " billed visits captured"
            : figures?.reason ||
              "This doctor has no billed visits for these dates.";
        };
        doctorCompliance(unit, shownName)
          .then(paintCompliance)
          .catch((e) => {
            if (e.status !== 401) paintCompliance(null);
          });
        // View for everyone he may be shown to; Download and Email for everyone but a doctor (D-24).
        const lists = element("div", null, v, { className: "doc-lists" });
        lists.style.cssText =
          "display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 18px";
        element("b", "Patient lists", lists);
        const choice = element("select", null, lists, { className: "gf-sel" });
        choice.setAttribute("aria-label", "Patient list");
        DOCTOR_LISTS.forEach(([kind, text]) =>
          element("option", text, choice, { value: kind }),
        );
        choice.value = DOCTOR_LISTS[0][0];
        const chosenScope = () => {
          const text = DOCTOR_LISTS.find(([k]) => k === choice.value)[1];
          return doctorListScope(unit.key, shownName, text + " — " + shownName);
        };
        const listStatus = element("span", "", lists);
        listStatus.setAttribute("role", "alert");
        const refused = (e) => {
          listStatus.textContent =
            e.status === 401 ? "Session expired. Sign in again." : e.message;
        };
        element("button", "View patients", lists, {
          type: "button",
          onclick: () => drill(choice.value, chosenScope()).catch(refused),
        });
        if (me.profile.exportAndEmail && me.profile.role !== "doctor") {
          element("button", "Download Excel", lists, {
            type: "button",
            onclick: () =>
              exportView(choice.value, chosenScope()).catch(refused),
          });
          element("button", "Email", lists, {
            type: "button",
            onclick: () =>
              composeAction(choice.value === "lost" ? "lostList" : "rowEmail", {
                kind: choice.value,
                scope: chosenScope(),
                unit: unit.key,
              }).catch(refused),
          });
        }
      }
      if (me.profile.role === "doctor")
        element(
          "div",
          "Download and email are not available on a doctor sign-in.",
          v,
          { className: "no-access doc-note" },
        );
    } catch (e) {
      v.replaceChildren();
      element("p", e.message, v);
    }
  }
  // Every level of Command Center is the one server page.
  const commandPage = (view) =>
    ["command", "cluster", "group", "insights"].includes(view)
      ? "command-center"
      : view === "payorwise"
        ? me?.pages?.includes("command-center")
          ? "command-center"
          : "conversion"
        : view;
  async function compose(to = "", subject = "", body = "", followup = false) {
    if (!me.profile.exportAndEmail)
      throw new Error("Messaging is not authorized");
    const view = activeView();
    if (!permitted(view)) throw new Error("This page is not authorized");
    const context = {
      unitKey: unitKey(),
      page: commandPage(view),
    };
    const d = modal(followup ? "Request follow-up" : "New email"),
      f = element("form", null, d);
    const input = (label, value, multi = false) => {
      const l = element("label", label, f),
        e = element(multi ? "textarea" : "input", null, l, { value });
      return e;
    };
    const recipients = input("To — one personalized message per recipient", to),
      cc = input("CC", ""),
      bcc = input("BCC", ""),
      sub = input("Subject", subject),
      text = input("Message", body, true);
    element("button", followup ? "Request follow-up" : "Send", f, {
      type: "submit",
    });
    const check = followup
      ? element("button", "Check status", f, { type: "button" })
      : null;
    if (check) check.hidden = true;
    const msg = element("p", "Nothing is sent until you press Send.", f);
    const split = (s) =>
      s
        .split(/[;,]/)
        .map((x) => x.trim())
        .filter(Boolean);
    let busy = false,
      attempted = false,
      requestId;
    if (check)
      check.onclick = async () => {
        if (busy) return;
        busy = true;
        check.disabled = true;
        try {
          const r = await request(api + "/followups");
          const record = r.followups?.find(
            (x) => x.id === me.userId + "-" + requestId,
          );
          msg.textContent =
            record &&
            record.unitKey === context.unitKey &&
            record.page === context.page
              ? record.deliveryStatus === "sent"
                ? "Saved — delivery confirmed by server."
                : record.deliveryStatus === "pending"
                  ? "Saved — delivery pending. Check status later."
                  : record.deliveryStatus === "failed"
                    ? "Saved — delivery failed. Do not resend automatically."
                    : "Saved — delivery unavailable or unconfirmed. Do not resend automatically."
              : "Follow-up status unavailable. Do not resend; check with an administrator.";
        } catch (e) {
          msg.textContent =
            e.status === 401
              ? "Session expired. Sign in again."
              : "Follow-up status unavailable. Do not resend; check later.";
        } finally {
          busy = false;
          check.disabled = false;
        }
      };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (busy || attempted) return;
      const addresses = split(recipients.value);
      if (
        !addresses.length ||
        (followup && addresses.length !== 1) ||
        !sub.value.trim() ||
        !text.value.trim()
      ) {
        msg.textContent = "Recipient, subject and message are required";
        return;
      }
      busy = true;
      d.querySelectorAll("button,input,textarea").forEach(
        (e) => (e.disabled = true),
      );
      const prevent = (e) => e.preventDefault();
      d.addEventListener("cancel", prevent);
      try {
        const messages = addresses.map((address) => ({
          ...context,
          to: [address],
          ...(followup ? {} : { typedRecipient: true }),
          cc: split(cc.value),
          bcc: split(bcc.value),
          subject: sub.value,
          body: text.value,
        }));
        if (followup) requestId = crypto.randomUUID();
        attempted = true;
        const r = await request(
          api + "/actions/" + (followup ? "followup" : "email"),
          {
            method: "POST",
            body: JSON.stringify(
              followup ? { ...messages[0], requestId } : { messages },
            ),
          },
        );
        if (followup || r.results?.every((x) => x.status === "sent"))
          f.onsubmit = (e) => e.preventDefault();
        msg.textContent = followup
          ? "Checking saved follow-up status…"
          : r.results?.every((x) => x.status === "sent")
            ? "Sent"
            : "Send status could not be confirmed. Do not resend automatically.";
      } catch (e) {
        msg.textContent =
          followup && attempted
            ? "Checking saved follow-up status…"
            : attempted
              ? "Send status unavailable. Do not resend automatically."
              : e.message;
      } finally {
        if (followup && attempted) {
          check.hidden = false;
          busy = false;
          await check.onclick();
        } else {
          d.querySelectorAll("button,input,textarea").forEach(
            (e) => (e.disabled = false),
          );
          if (attempted)
            f.querySelectorAll("button").forEach((e) => (e.disabled = true));
          busy = false;
        }
        d.removeEventListener("cancel", prevent);
      }
    };
  }
  const narrowingOf = (filters) =>
    Object.fromEntries(
      [
        "challenge",
        "reasonGroup",
        "procedure",
        "deptLabel",
        "doctorLabel",
        "deptLabels",
        "doctorLabels",
        "listDepartments",
        "listDoctors",
        "slm",
        "service",
        "adviceFlag",
        "payorName",
        "admissionType",
        "estimateGiven",
        "leadAge",
        "listDepartment",
        "listStatus",
        "listSource",
        "leadSource",
      ]
        .filter((key) => filters[key])
        .map((key) => [key, filters[key]]),
    );
  const EXPORT_KINDS = [
    "pipeline",
    "olderOpen",
    "lost",
    "recon",
    "billedNotCap",
    "billedVisits",
    "capNotBilled",
    "neverCalled",
    "calls",
    "converted",
    "opp",
    "billed",
    "captured",
    "advised",
    "admitted",
    "conversion",
    "flash",
    "mom",
    "opportunity",
    "custom",
    "pipelineFocus",
  ];
  async function exportView(kind, scope = {}, format = "xlsx", ticks = {}) {
    if (!me.profile.exportAndEmail || me.profile.role === "doctor")
      throw new Error("Export is not authorized");
    if (!EXPORT_KINDS.includes(kind) || (format === "pdf" && kind !== "custom"))
      throw new Error("This file can't be prepared for this selection.");
    // The Pipeline page's list carries its own focus, challenge and SLM; no page filter applies to it.
    const filters =
      kind === "pipelineFocus"
        ? { ...window.OCTA_RENDER.filters(), ...scope }
        : actionFilters(kind, scope);
    const q = filterQuery(filters);
    // A combined unit (owner decision 2026-12-03): a member is that unit, split as the page reads it;
    // Vizag's Both is its two units. Never the pair's own name, which is no unit to the server.
    const group = unitGroup(q.get("unit"));
    const member = group?.members.find((m) => m.key === q.get("member"));
    const units = member
      ? { unitKey: member.key, ...(group.split ? { split: true } : {}) }
      : group
        ? { unitKeys: group.members.map((m) => m.key) }
        : q.has("unit")
          ? { unitKey: q.get("unit") }
          : { unitKeys: me.units.map((u) => u.key) };
    if (filters.department !== undefined && !units.unitKey)
      throw new Error("Choose one authorized unit for department export");
    const body = {
      format,
      kind,
      // "All units" is every unit in this user's scope; the server re-checks each.
      ...units,
      from: q.get("from"),
      to: q.get("to"),
      payor: q.get("payor") || "All",
      casemix: q.get("casemix") || "All",
      base: q.get("base"),
      ...(q.get("specialty") ? { specialty: q.get("specialty") } : {}),
      ...(filters.doctor ? { doctor: filters.doctor } : {}),
      ...(filters.ageSubset ? { ageSubset: filters.ageSubset } : {}),
      ...(filters.department !== undefined
        ? { department: filters.department }
        : {}),
      ...(kind === "pipelineFocus" ? { focus: scope.focus } : {}),
      // The server refuses one of these on a list it can't narrow, so no broader file.
      ...narrowingOf(filters),
      // Ticks narrow the file as they do the email; the server audits a count only.
      ...ticks,
      // The builder's ticked columns, in its order: the file holds what the preview shows.
      ...(kind === "custom"
        ? {
            customSource: "mom",
            columns: window.OCTA_RENDER.customColumns?.() ?? undefined,
          }
        : {}),
    };
    // As-on-today lists ignore the dates, so their file is named by today, not by the date filter.
    const asOnToday = ["pipeline", "olderOpen"].includes(kind);
    // The user decides first: nothing is prepared, released or audited until Download is pressed.
    const notes = [
      "Records may change while the file is prepared, so it can differ slightly from the screen.",
      ...(kind === "lost"
        ? ["Dates here are consultation dates, not the date the lead was lost."]
        : kind === "pipelineFocus"
          ? [
              "Patients advised in the chosen dates and still open today, at the focus on screen, highest value first.",
            ]
          : asOnToday
            ? [
                "This is today's open list" +
                  (kind === "pipeline"
                    ? " (under 90 days)"
                    : " (90 days or more)") +
                  ". The date filter does not change it.",
              ]
            : []),
      "This download is recorded in the audit log.",
    ];
    // A custom report or a PDF is a report, not a patient list.
    const confirmTitle =
      kind === "custom" || format === "pdf"
        ? "Download this report?"
        : "Download this list?";
    if (!(await confirmDownload(notes, confirmTitle))) return;
    show("Preparing download…");
    const r = await request(
      api + "/actions/export",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
      true,
    );
    const status = r.headers.get("X-Export-Source-Status"),
      consistency = r.headers.get("X-Export-Consistency");
    if (
      !r.headers
        .get("Content-Type")
        ?.includes(format === "pdf" ? "application/pdf" : "spreadsheetml") ||
      !["available", "partial"].includes(status) ||
      r.headers.get("X-Export-Pagination") !== "complete" ||
      !consistency?.trim()
    )
      throw new Error(
        "This file can't be prepared right now. Please try again shortly.",
      );
    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Kolkata",
    });
    const url = URL.createObjectURL(await r.blob());
    const name =
      "octa-" +
      kind +
      "-" +
      (body.unitKey ?? "all-units") +
      "-" +
      (asOnToday ? "as-on-" + today : body.from + "-" + body.to) +
      "." +
      format;
    const a = element("a", null, document.body, { href: url, download: name });
    show(
      status === "partial"
        ? "Downloaded. Some details are not available in this file."
        : "",
    );
    try {
      a.click();
    } finally {
      a.remove();
    }
    savedFile(url, name, status === "partial");
  }
  // Many browsers refuse a save that a script starts once the file has come back, since the user's
  // click was seconds earlier. The ready box's link is the user's own click, so the file always saves.
  function savedFile(url, name, partial) {
    document.getElementById("octa-saved")?.close?.();
    const d = element("dialog", null, document.body, {
      id: "octa-saved",
      className: "modal octa-modal octa-confirm",
    });
    element(
      "h3",
      "Your file is ready",
      element("div", null, element("div", null, d, { className: "m-hd" })),
    );
    element("p", name, d);
    element(
      "p",
      "If it isn't in your downloads, press Save file." +
        (partial ? " Some details are not available in this file." : ""),
      d,
    );
    const actions = element("div", null, d, { className: "m-actions" });
    element("a", "Save file", actions, {
      href: url,
      download: name,
      className: "btn-primary",
      onclick: () => setTimeout(() => d.close(), 300),
    });
    element("button", "Close", actions, {
      type: "button",
      className: "btn-secondary",
      onclick: () => d.close(),
    });
    d.addEventListener("close", () => {
      d.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    d.showModal?.();
  }
  /* A table on screen as an Excel file, made in the browser (owner, 2026-12-07: Main KPI and CONGO
     tables). Only the figures the viewer already sees, no patient rows, so no server round trip. A
     real .xlsx: one sheet, a bold header block, numbers as numbers and per cents as per cents. */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  // A zip with every entry stored (no compression): what an .xlsx is, without a library.
  function zipStored(files) {
    const enc = new TextEncoder();
    const parts = [],
      central = [];
    let offset = 0;
    for (const [name, text] of files) {
      const nameB = enc.encode(name),
        data = enc.encode(text),
        crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameB.length, true);
      parts.push(new Uint8Array(local.buffer), nameB, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, nameB.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), nameB);
      offset += 30 + nameB.length + data.length;
    }
    const size = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  }
  const xmlText = (s) =>
    String(s)
      .split("")
      .filter(
        (ch) => ch.charCodeAt(0) > 31 || [9, 10, 13].includes(ch.charCodeAt(0)),
      )
      .join("")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const colName = (i) => {
    let s = "";
    for (i += 1; i > 0; i = Math.floor((i - 1) / 26))
      s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    return s;
  };
  /* rows: arrays of cells; a cell is a string, a number, {pct: fraction} or null. The first headRows
     rows are bold; merges are [r0, c0, r1, c1] (0-based) for a header that spans cells. */
  function tableXlsx({ sheet, rows, headRows = 1, merges = [] }) {
    const cell = (v, r, c) => {
      const ref = colName(c) + (r + 1);
      const head = r < headRows;
      if (v == null || v === "") return head ? `<c r="${ref}" s="1"/>` : "";
      if (typeof v === "object" && Number.isFinite(v.pct))
        return `<c r="${ref}" s="${head ? 1 : 2}"><v>${v.pct}</v></c>`;
      if (typeof v === "number" && Number.isFinite(v))
        return `<c r="${ref}"${head ? ' s="1"' : ""}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${head ? ' s="1"' : ""}><is><t xml:space="preserve">${xmlText(v)}</t></is></c>`;
    };
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const sheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="' +
      headRows +
      '" topLeftCell="C' +
      (headRows + 1) +
      '" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>' +
      Array.from(
        { length: cols },
        (_, i) =>
          `<col min="${i + 1}" max="${i + 1}" width="${i < 2 ? 30 : 13}" customWidth="1"/>`,
      ).join("") +
      "</cols><sheetData>" +
      rows
        .map(
          (r, ri) =>
            `<row r="${ri + 1}">` +
            r.map((v, ci) => cell(v, ri, ci)).join("") +
            "</row>",
        )
        .join("") +
      "</sheetData>" +
      (merges.length
        ? `<mergeCells count="${merges.length}">` +
          merges
            .map(
              ([r0, c0, r1, c1]) =>
                `<mergeCell ref="${colName(c0)}${r0 + 1}:${colName(c1)}${r1 + 1}"/>`,
            )
            .join("") +
          "</mergeCells>"
        : "") +
      "</worksheet>";
    const name = xmlText(
      String(sheet || "Sheet1")
        .replace(/[\\/?*[\]:]/g, " ")
        .slice(0, 31),
    );
    return zipStored([
      [
        "[Content_Types].xml",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      ],
      [
        "_rels/.rels",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ],
      [
        "xl/workbook.xml",
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ],
      [
        "xl/_rels/workbook.xml.rels",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      ],
      [
        "xl/styles.xml",
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.00%"/></numFmts><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFECF3FF"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
      ],
      ["xl/worksheets/sheet1.xml", sheetXml],
    ]);
  }
  function saveTableXlsx(fileName, table) {
    if (!me?.profile?.exportAndEmail || me.profile.role === "doctor")
      throw new Error("Downloads are not authorized");
    const url = URL.createObjectURL(tableXlsx(table));
    const a = element("a", null, document.body, {
      href: url,
      download: fileName,
    });
    try {
      a.click();
    } finally {
      a.remove();
    }
    savedFile(url, fileName, false);
  }
  // Draft from the server, the user edits, each recipient is one request (README composer contract).
  async function composeAction(action, options = {}) {
    if (!me.profile.exportAndEmail)
      throw new Error("Messaging is not authorized");
    const view = activeView();
    if (!permitted(view)) throw new Error("This page is not authorized");
    // A row or league line names its own unit; everywhere else it is the unit in force.
    const named =
      options.unit ??
      (["All", "All units"].includes(options.scope?.unit)
        ? undefined
        : options.scope?.unit);
    const key = named
      ? me.units.find((u) => u.key === named || u.label === named)?.key
      : unitKey();
    if (!key) throw new Error("Choose one authorized unit");
    const page = commandPage(view);
    let selection;
    if (options.kind) {
      // The attachment is always read for the unit the draft names, never for the page's unit.
      const filters = actionFilters(options.kind, {
        ...options.scope,
        ...(named ? { unit: key } : {}),
      });
      const q = filterQuery(filters);
      if (q.has("unit") && q.get("unit") !== key)
        throw new Error("Choose one authorized unit");
      selection = {
        kind: options.kind,
        filters: {
          from: q.get("from"),
          to: q.get("to"),
          payor: q.get("payor") || "All",
          casemix: q.get("casemix") || "All",
          base: q.get("base"),
          ...(q.get("specialty") ? { specialty: q.get("specialty") } : {}),
          ...(filters.doctor ? { doctor: filters.doctor } : {}),
          ...(filters.department !== undefined
            ? { department: filters.department }
            : {}),
          ...(filters.ageSubset ? { ageSubset: filters.ageSubset } : {}),
          // The attachment holds the list on screen; the server refuses what it can't narrow.
          ...narrowingOf(filters),
        },
      };
    }
    if (selection && options.uhids?.length)
      selection.filters.uhids = options.uhids;
    if (selection && options.exceptUhids?.length)
      selection.filters.exceptUhids = options.exceptUhids;
    const r = await request(api + "/actions/compose", {
      method: "POST",
      body: JSON.stringify({
        action,
        unitKey: key,
        page,
        ...(selection ? { selection } : {}),
        ...(options.recipients?.length
          ? { recipientUserIds: options.recipients }
          : {}),
        ...(options.metric ? { metric: options.metric } : {}),
        ...(options.slms?.length ? { slms: options.slms } : {}),
        ...(options.departments?.length
          ? { departments: options.departments }
          : {}),
        ...(options.items?.length ? { items: options.items } : {}),
        ...(options.rowRecipient ? { rowRecipient: options.rowRecipient } : {}),
      }),
    });
    // From a patient list the composer stacks over it, so the list, its filters and ticks stay.
    const listOpen = !!document.getElementById("octa-dialog")?.open;
    const d =
      options.host ||
      modal(COMPOSE_TITLES[action] || "Email", "From: " + r.from, listOpen);
    if (options.host) {
      element("h3", r.draft?.subject || "", d);
      element("p", "From: " + r.from, d);
    }
    const records = (n) =>
      Number(n).toLocaleString("en-IN") +
      (n === 1 ? " record" : " records") +
      " · Excel attached";
    // The count shows once: on each To line when the server names recipients, else here.
    if (r.summary?.rowCount != null && !r.messages?.length)
      element("p", records(r.summary.rowCount), d, { className: "m-sub" });
    if (r.missing?.length) {
      const list = element("ul", null, d);
      const words = {
        slm_not_mapped: "no contact configured yet",
        slm_not_staff: "the configured contact is not on the staff list",
        not_configured: "no contact configured yet",
        no_email: "no email on file",
        owner_not_configured: "Owner not configured",
      };
      r.missing.forEach((m) =>
        element("li", m.name + ": " + (words[m.reason] ?? m.reason), list),
      );
    }
    if (r.blocked) {
      element("p", "Nothing can be sent until the names above are fixed.", d);
      return d;
    }
    if (r.typedRefusal && r.typed?.length)
      element(
        "p",
        "No contact on file for: " +
          r.typed.map((t) => t.label).join(", ") +
          ". " +
          r.typedRefusal,
        d,
        { className: "no-access" },
      );
    const split = (s) =>
      s
        .split(/[;,]/)
        .map((x) => x.trim())
        .filter(Boolean);
    const editor = (draft, heading, pick, sentTo) => {
      const f = element("form", null, d);
      element("h3", heading, f, { className: "compose-to" });
      const toUserId = pick?.(f);
      const subject = element("input", null, element("label", "Subject", f), {
        value: draft.subject,
      });
      const text = element("textarea", null, element("label", "Message", f), {
        value: draft.body,
      });
      const cc = element("input", null, element("label", "CC", f));
      const bcc = element("input", null, element("label", "BCC", f));
      const press = element("button", "Send", f, { type: "submit" });
      const status = element("p", "", f);
      status.setAttribute("role", "status");
      // A follow-up's id, as the server stores it, so its delivery can be read back.
      const followupId = (result) =>
        result?.followup?.id ??
        result?.id ??
        (draft.requestId ? me.userId + "-" + draft.requestId : null);
      const offerCheck = (result, out = status, host = f) => {
        if (f.querySelector?.(".compose-check")) return;
        const id = followupId(result);
        if (!id) return;
        const check = element("button", "Check status", host, {
          type: "button",
          className: "btn-secondary compose-check",
        });
        check.onclick = async () => {
          check.disabled = true;
          try {
            const list = await request(api + "/followups");
            const record = list.followups?.find((x) => x.id === id);
            out.textContent = record
              ? followupStatus(record)
              : "Follow-up status unavailable. Do not resend; check later.";
          } catch (e) {
            out.textContent =
              e.status === 401
                ? "Session expired. Sign in again."
                : "Follow-up status unavailable. Do not resend; check later.";
          } finally {
            check.disabled = false;
          }
        };
      };
      // Sent: the form gives way to a clear done state with one way out.
      const done = (result, who = sentTo) => {
        [...f.children].forEach((c) => (c.hidden = true));
        const ok = element("p", "Sent" + (who ? " to " + who : "") + ".", f, {
          className: "compose-done",
        });
        ok.setAttribute("role", "status");
        const actions = element("div", null, f, { className: "m-actions" });
        if (draft.requestId) {
          f.querySelector?.(".compose-check")?.remove();
          offerCheck(result, ok, actions);
        }
        if (typeof d.close === "function")
          element("button", "Done", actions, {
            type: "button",
            className: "btn-primary",
            onclick: () => d.close(),
          });
      };
      f.onsubmit = async (event) => {
        event.preventDefault();
        if (press.disabled) return;
        const chosen = toUserId ? toUserId() : undefined;
        if (toUserId && !chosen) {
          status.textContent = "Choose a recipient.";
          return;
        }
        press.disabled = true;
        const send = {
          ...draft,
          ...(typeof chosen === "string" ? { toUserId: chosen } : {}),
          ...(chosen?.to ? { to: [chosen.to] } : {}),
          ...(chosen?.typed ? { typedRecipient: true } : {}),
          ...(split(cc.value).length ? { cc: split(cc.value) } : {}),
          ...(split(bcc.value).length ? { bcc: split(bcc.value) } : {}),
          subject: subject.value,
          body: text.value,
        };
        // A follow-up keeps its requestId: a replay answers 409 and never resends.
        const endpoint = draft.requestId
          ? "/actions/followup"
          : "/actions/email";
        try {
          const result = await request(api + endpoint, {
            method: "POST",
            body: JSON.stringify(send),
          });
          const outcome =
            result.results?.[0]?.status ?? result.deliveryStatus ?? "sent";
          if (outcome === "failed" && draft.requestId)
            draft.requestId = crypto.randomUUID();
          status.textContent =
            outcome === "sent"
              ? ""
              : outcome === "failed"
                ? "Not sent. You can press Send again."
                : "Delivery could not be confirmed. Do not resend.";
          press.disabled = outcome === "sent" || outcome !== "failed";
          if (outcome === "sent")
            done(
              result,
              sentTo ||
                (typeof chosen === "string"
                  ? f.querySelector?.("select[aria-label=Recipient]")
                      ?.selectedOptions?.[0]?.textContent
                  : chosen?.to),
            );
          else if (draft.requestId) offerCheck(result);
        } catch (e) {
          if (e.status === 422) {
            status.textContent =
              "Recipient has no email on file. Nothing was sent.";
            press.disabled = false;
          } else if (e.status === 403 && e.plain) {
            status.textContent = "Not sent. " + e.plain;
            press.disabled = false;
          } else if (e.status === 403) {
            status.textContent =
              "Not sent: that address is not allowed for this unit" +
              (draft.selection
                ? ", and a patient list only goes to staff who can see it."
                : ".");
            press.disabled = false;
          } else if (e.status === 400) {
            status.textContent =
              "Not sent: check the To, CC and BCC addresses.";
            press.disabled = false;
          } else if (e.status === 409 && e.body?.deliveryStatus === "failed") {
            // Recorded but never delivered: a fresh id makes the next Send a new attempt.
            if (draft.requestId) draft.requestId = crypto.randomUUID();
            status.textContent =
              "Not sent: the last attempt failed. Press Send to try again.";
            press.disabled = false;
          } else if (e.status === 409) {
            status.textContent = "Already recorded. Not sent again.";
          } else if (e.status === 502) {
            status.textContent =
              "Delivery could not be confirmed. Do not resend.";
            // An uncertain follow-up answers 502 with its id: offer the status read-back.
            if (draft.requestId) offerCheck(e.body);
          } else if (e.status === 503) {
            // Nothing left: a fresh request id, so pressing Send again is a new attempt, not a replay.
            if (draft.requestId) draft.requestId = crypto.randomUUID();
            status.textContent =
              "Not sent: email is unavailable right now. Press Send to try again.";
            press.disabled = false;
          } else {
            status.textContent = "Not sent: " + e.message;
            press.disabled = false;
          }
        }
      };
    };
    (r.messages || []).forEach((m) =>
      editor(
        m.send,
        "To: " +
          m.recipient.displayName +
          (m.rowCount == null
            ? r.summary?.rowCount == null
              ? ""
              : " · " + records(r.summary.rowCount)
            : " · " + records(m.rowCount)),
        undefined,
        m.recipient.displayName,
      ),
    );
    // No contact configured for these: the sender types the address, then presses Send.
    (r.typedRefusal ? [] : r.typed || []).forEach((t) =>
      editor(
        t.send,
        "To: " + t.label,
        (f) => {
          if (t.note) element("p", t.note, f);
          const address = element(
            "input",
            null,
            element("label", "Type the recipient's email", f),
            { type: "email", value: t.to || "" },
          );
          address.required = true;
          address.dataset.typedRecipient = "true";
          return () =>
            address.value.trim()
              ? { to: address.value.trim().toLowerCase(), typed: true }
              : undefined;
        },
        t.label,
      ),
    );
    // List actions: the sender picks To from the staff list.
    if (!r.messages?.length && !r.typed?.length)
      editor(r.draft, "To", (f) => {
        const search = element(
          "input",
          null,
          element("label", "Find staff", f),
        );
        const select = element("select", null, f);
        select.setAttribute("aria-label", "Recipient");
        // A patient list's typed address must be staff anyway, so only a list-free draft is refused.
        const noTyping = r.typedRefusal && !r.draft?.selection;
        if (noTyping) element("p", r.typedRefusal, f);
        const typedLabel = element("label", "Or type an email", f, {
          hidden: !!noTyping,
        });
        const typedTo = element("input", null, typedLabel, { type: "email" });
        const load = async () => {
          const q = new URLSearchParams({ unitKey: key });
          if (search.value.trim()) q.set("q", search.value.trim());
          const found = await request(api + "/recipients?" + q);
          select.replaceChildren();
          element("option", "Choose a recipient", select, { value: "" });
          (found.recipients || []).forEach((p) =>
            element(
              "option",
              (p.displayName ?? p.name ?? p.userId) +
                (p.email ? "" : " (no email on file)"),
              select,
              { value: p.userId, disabled: !p.email },
            ),
          );
        };
        search.onchange = () => load().catch(fail);
        load().catch(fail);
        return () =>
          typedTo.value.trim()
            ? {
                to: typedTo.value.trim().toLowerCase(),
                // A patient list stays with authorized staff, so only a list-free email is typed.
                ...(r.draft?.selection ? {} : { typed: true }),
              }
            : select.value;
      });
    return d;
  }
  // A schedule omits its dates so each run reads month to date; a plain save keeps the view's dates.
  function reportDefinition(choice, scheduled) {
    const q = filterQuery(OCTA_RENDER.filters());
    const columns =
      choice === "custom" ? OCTA_RENDER.customColumns?.() : undefined;
    return {
      dataset: choice === "custom" ? "mom" : choice,
      filters: {
        payor: q.get("payor") || "All",
        casemix: q.get("casemix") || "All",
        base: q.get("base"),
        ...(q.get("specialty") ? { specialty: q.get("specialty") } : {}),
        ...(scheduled
          ? {}
          : { from: q.get("from") || undefined, to: q.get("to") || undefined }),
      },
      ...(columns?.length ? { columns } : {}),
    };
  }
  const WEEKDAYS = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  // "Weekly · Mon 07:00 IST → 3 recipients"
  const scheduleText = (s) => {
    const when =
      s.cadence === "weekly"
        ? "Weekly · " + (WEEKDAYS[s.weekday] || "").slice(0, 3)
        : s.cadence === "monthly"
          ? "Monthly · day " + s.dayOfMonth
          : "Daily";
    const n = s.recipients?.length || 0;
    return (
      when +
      " " +
      String(s.hour).padStart(2, "0") +
      ":00 IST → " +
      n +
      (n === 1 ? " recipient" : " recipients")
    );
  };
  // When a schedule next runs, in IST, from its cadence and the day it last sent.
  function nextRun(s, lastSentDate, now = new Date()) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(now)
        .map((x) => [x.type, x.value]),
    );
    const today = Date.UTC(+parts.year, +parts.month - 1, +parts.day);
    for (let i = 0; i <= 62; i++) {
      const day = new Date(today + i * 86400000);
      const iso = day.toISOString().slice(0, 10);
      if (i === 0 && lastSentDate === iso) continue;
      const fits =
        s.cadence === "daily" ||
        (s.cadence === "weekly" && day.getUTCDay() === s.weekday) ||
        (s.cadence === "monthly" && day.getUTCDate() === s.dayOfMonth);
      if (!fits) continue;
      if (i === 0 && +parts.hour >= s.hour) return "due now";
      return (
        day.toLocaleDateString("en-IN", {
          timeZone: "UTC",
          weekday: "short",
          day: "numeric",
          month: "short",
        }) +
        ", " +
        String(s.hour).padStart(2, "0") +
        ":00 IST"
      );
    }
    return "";
  }
  async function reports() {
    const d = modal("Saved and shared reports"),
      list = element("div", null, d),
      f = element("form", null, d);
    const nameLabel = element("label", "Report name", f);
    const name = element("input", null, nameLabel, { type: "text" });
    // A checkbox reads input first, then its words, on one line.
    const sharedLabel = element("label", null, f, { className: "check-row" });
    const shared = element("input", null, sharedLabel, { type: "checkbox" });
    element("span", "Share within authorized unit", sharedLabel);
    const nameError = element("span", "", nameLabel, {
      id: "rep-name-error",
      className: "field-error",
    });
    nameError.setAttribute("role", "alert");
    name.setAttribute("aria-describedby", "rep-name-error");
    const dataset = element("select", null, element("label", "Report", f));
    dataset.setAttribute("aria-label", "Report");
    const customColumns = window.OCTA_RENDER.customColumns?.();
    [
      ...(customColumns?.length
        ? [["custom", "Custom report (chosen columns)"]]
        : []),
      ["flash", "Flash report"],
      ["mom", "Month-on-month"],
      ["conversion", "Conversion report"],
      ["pipeline", "Pipeline UHID list"],
      ["lost", "Lost leads"],
    ].forEach(([value, label]) => element("option", label, dataset, { value }));
    const switchedOff = element(
      "p",
      "Automatic emails are switched off by the administrator, so schedules are saved but nothing is sent until they are switched on.",
      f,
      { className: "note", hidden: true },
    );
    const cadence = element("select", null, element("label", "Schedule", f));
    cadence.setAttribute("aria-label", "Schedule");
    [
      ["None", "None"],
      ["daily", "Daily"],
      ["weekly", "Weekly"],
      ["monthly", "Monthly"],
    ].forEach(([value, label]) => element("option", label, cadence, { value }));
    const hourLabel = element("label", "Hour (IST)", f);
    const hour = element("input", null, hourLabel, { type: "number" });
    hour.min = "0";
    hour.max = "23";
    hour.step = "1";
    hour.value = "8";
    const hourError = element("span", "", hourLabel, {
      id: "rep-hour-error",
      className: "field-error",
    });
    hourError.setAttribute("role", "alert");
    hour.setAttribute("aria-describedby", "rep-hour-error");
    const weekday = element("select", null, element("label", "Weekday", f));
    WEEKDAYS.forEach((label, value) =>
      element("option", label, weekday, { value: String(value) }),
    );
    weekday.value = "1";
    // 1-28, so every month has the day.
    const dayOfMonth = element(
      "select",
      null,
      element("label", "Day of month", f),
    );
    for (let n = 1; n <= 28; n++)
      element("option", String(n), dayOfMonth, { value: String(n) });
    const recipientsLabel = element(
      "label",
      "Scheduled recipients (comma separated)",
      f,
    );
    const recipients = element("input", null, recipientsLabel, {
      type: "text",
    });
    const recipientsError = element("span", "", recipientsLabel, {
      id: "rep-recipients-error",
      className: "field-error",
    });
    recipientsError.setAttribute("role", "alert");
    recipients.setAttribute("aria-describedby", "rep-recipients-error");
    // Goes to the user by default; others come from the staff list (spec D.10).
    recipients.value = me.email || "";
    const staffPick = element("select", null, f);
    staffPick.setAttribute("aria-label", "Add from the staff list");
    element("option", "Add from the staff list", staffPick, { value: "" });
    staffPick.onchange = () => {
      if (!staffPick.value) return;
      const have = recipients.value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (!have.includes(staffPick.value)) have.push(staffPick.value);
      recipients.value = have.join(", ");
      staffPick.value = "";
    };
    (async () => {
      const found = await request(
        api + "/recipients?" + new URLSearchParams({ unitKey: unitKey() }),
      );
      (found.recipients || [])
        .filter((p) => p.email)
        .forEach((p) =>
          element("option", p.displayName, staffPick, { value: p.email }),
        );
    })().catch(() => {});
    // The schedule's hour, weekday and recipients show only once a schedule is chosen;
    // the weekday only for a weekly one.
    const hideField = (input, hidden) => {
      (input.parentElement || input).hidden = hidden;
    };
    const syncSchedule = () => {
      const on = cadence.value !== "None";
      hideField(hour, !on);
      hideField(weekday, cadence.value !== "weekly");
      hideField(dayOfMonth, cadence.value !== "monthly");
      hideField(recipients, !on);
      staffPick.hidden = !on;
    };
    cadence.onchange = syncSchedule;
    syncSchedule();
    // Edit fills this form from a saved row; Save then updates that report by its id.
    // The report keeps its own unit and filters: the page on screen never rewrites them.
    let editingId = null;
    let editingReport = null;
    let editingChoice = null;
    const cancelEdit = element("button", "Cancel edit", null, {
      type: "button",
      className: "btn-secondary",
      hidden: true,
    });
    const save = element("button", "Save current report configuration", f, {
        type: "submit",
      }),
      message = element(
        "p",
        "A saved schedule does not confirm that a report was delivered.",
        f,
      );
    save.after?.(cancelEdit);
    const resetForm = () => {
      editingId = null;
      editingReport = null;
      editingChoice = null;
      save.textContent = "Save current report configuration";
      cancelEdit.hidden = true;
      name.value = "";
      shared.checked = false;
      dataset.selectedIndex = 0;
      cadence.value = "None";
      hour.value = "8";
      weekday.value = "1";
      dayOfMonth.value = "1";
      recipients.value = me.email || "";
      nameError.textContent = "";
      hourError.textContent = "";
      recipientsError.textContent = "";
      syncSchedule();
    };
    cancelEdit.onclick = () => {
      resetForm();
      message.textContent = "";
    };
    const startEdit = (report) => {
      editingId = report.id;
      editingReport = report;
      name.value = report.name;
      shared.checked = !!report.shared;
      const wanted =
        report.definition?.columns?.length &&
        [...dataset.options].some((o) => o.value === "custom")
          ? "custom"
          : report.definition?.dataset;
      if ([...dataset.options].some((o) => o.value === wanted))
        dataset.value = wanted;
      editingChoice = dataset.value;
      const s = report.schedule;
      cadence.value = s?.cadence ?? "None";
      if (s) {
        hour.value = String(s.hour);
        if (s.weekday != null) weekday.value = String(s.weekday);
        if (s.dayOfMonth != null) dayOfMonth.value = String(s.dayOfMonth);
        recipients.value = (s.recipients || []).join(", ");
      }
      syncSchedule();
      save.textContent = "Save changes";
      cancelEdit.hidden = false;
      message.textContent =
        'Editing "' + report.name + '". Save changes updates it.';
      name.focus?.();
    };
    const refresh = async () => {
      const r = await request(api + "/reports");
      if (!Array.isArray(r.reports)) throw new Error("Reports unavailable");
      switchedOff.hidden = r.automaticEmails !== false;
      list.replaceChildren();
      r.reports.forEach((report) => {
        const row = element("div", null, list, { className: "rep-row" });
        const text = element("div", null, row, { className: "rep-text" });
        element("b", report.name, text);
        const meta = element(
          "span",
          [
            report.shared ? "Shared" : "Private",
            me.units.find((u) => u.key === report.unitKey)?.label ||
              report.unitKey,
            report.schedule ? scheduleText(report.schedule) : "Not scheduled",
            ...(report.schedule
              ? [
                  r.automaticEmails === false
                    ? "Paused: automatic emails are off"
                    : "Next: " +
                      (nextRun(report.schedule, report.lastSentDate) ||
                        "Not available"),
                  "Last sent: " +
                    (report.lastSentDate
                      ? new Date(
                          report.lastSentDate + "T00:00:00Z",
                        ).toLocaleDateString("en-IN", {
                          timeZone: "UTC",
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })
                      : "Not yet"),
                ]
              : []),
          ].join(" · "),
          text,
          { className: "rep-meta" },
        );
        if (report.schedule) meta.title = report.schedule.recipients.join(", ");
        const actions = element("div", null, row, { className: "rep-actions" });
        if (report.ownerUserId === me.userId || me.profile.admin)
          element("button", "Edit", actions, {
            type: "button",
            onclick: () => startEdit(report),
          });
        element("button", "Apply", actions, {
          type: "button",
          onclick: async () => {
            try {
              const fresh = await request(api + "/reports");
              const item = fresh.reports.find((x) => x.id === report.id);
              if (!item) throw new Error("Report no longer available");
              const filter = item.definition?.filters;
              if (!filter || !me.units.some((u) => u.key === item.unitKey))
                throw new Error("Report scope not authorized");
              const p = await refetch({
                ...filter,
                unit: item.unitKey,
              });
              await OCTA_RENDER(p, { view: "reports" });
              if (Array.isArray(item.definition?.columns))
                OCTA_RENDER.restoreCustomColumns?.(item.definition.columns);
              d.close();
            } catch (e) {
              message.textContent = e.message;
            }
          },
        });
        element("button", "Delete", actions, {
          type: "button",
          onclick: async () => {
            if (
              !window.confirm('Delete the saved report "' + report.name + '"?')
            )
              return;
            try {
              await request(api + "/reports/" + encodeURIComponent(report.id), {
                method: "DELETE",
              });
              await refresh();
              message.textContent = 'Deleted "' + report.name + '" ✓';
            } catch (e) {
              message.textContent =
                e.status === 403
                  ? "Only the person who saved this report, or an admin, can delete it."
                  : e.message;
            }
          },
        });
      });
      if (!r.reports.length)
        element("p", "No saved reports yet.", list).className = "note";
      return r;
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!name.value.trim()) {
        nameError.textContent = "Name required";
        name.focus();
        return;
      }
      nameError.textContent = "";
      hourError.textContent = "";
      recipientsError.textContent = "";
      if (cadence.value !== "None") {
        // A blank or partial hour must not save as midnight.
        const h = hour.value.trim();
        if (!/^\d{1,2}$/.test(h) || Number(h) > 23) {
          hourError.textContent = "Hour must be 0–23";
          hour.focus?.();
          return;
        }
        const bad = recipients.value
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
          .filter((x) => !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(x));
        if (bad.length) {
          recipientsError.textContent =
            "Not an email address: " + bad.join(", ");
          recipients.focus?.();
          return;
        }
      }
      save.disabled = true;
      try {
        const schedule =
          cadence.value === "None"
            ? null
            : {
                cadence: cadence.value,
                hour: Number(hour.value),
                ...(cadence.value === "weekly"
                  ? { weekday: Number(weekday.value) }
                  : {}),
                ...(cadence.value === "monthly"
                  ? { dayOfMonth: Number(dayOfMonth.value) }
                  : {}),
                recipients: recipients.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              };
        let definition = reportDefinition(dataset.value, !!schedule);
        if (editingReport?.definition) {
          // Editing: the saved filters stay. Only a changed Report choice swaps the dataset
          // and columns; a schedule has no fixed dates.
          const saved = editingReport.definition;
          const filters = { ...(saved.filters || {}) };
          if (schedule) {
            delete filters.from;
            delete filters.to;
          }
          const { columns: savedColumns, ...rest } = saved;
          definition =
            dataset.value === editingChoice
              ? {
                  ...rest,
                  filters,
                  ...(savedColumns ? { columns: savedColumns } : {}),
                }
              : {
                  ...rest,
                  dataset: definition.dataset,
                  filters,
                  ...(definition.columns
                    ? { columns: definition.columns }
                    : {}),
                };
        }
        const result = await request(api + "/reports", {
          method: "POST",
          body: JSON.stringify({
            ...(editingId ? { id: editingId } : {}),
            name: name.value,
            unitKey: editingReport?.unitKey ?? unitKey(),
            shared: shared.checked,
            definition,
            schedule,
          }),
        });
        const check = await refresh();
        if (!check.reports.some((r) => r.id === result.report?.id))
          throw new Error("Saved report could not be verified");
        message.textContent =
          (editingId ? 'Updated "' : 'Saved "') +
          name.value.trim() +
          '" ✓ It is listed above.';
        // Ready for the next one: the form starts empty again.
        resetForm();
      } catch (e) {
        message.textContent =
          e.status === 400
            ? "Not saved: check the report name and the recipients."
            : e.status === 403
              ? "Not saved: one or more recipients are not staff of this unit."
              : e.message;
      } finally {
        save.disabled = false;
      }
    };
    try {
      await refresh();
    } catch (e) {
      message.textContent = e.message;
    }
  }
  function hooks() {
    const original = window.go;
    const originalNav = window.navTo;
    window.go = (view, options) => {
      if (!permitted(view)) {
        show("This page is not authorized");
        return;
      }
      current = view;
      if (noticeText === "This page is not authorized") noticeText = "";
      paintNotice();
      if (view === "doctor") return doctor(options?.name, options);
      const result = original(view, options);
      void loadViewSection(view);
      return result;
    };
    window.navTo = (v) => {
      if (!permitted(v)) return window.go(v, { noPush: true });
      return originalNav(v);
    };
    const drillMap = {
      openReconModal: "recon",
      openLostModal: "lost",
      openNeverCalled: "neverCalled",
      openPipeDetail: "pipeline",
      openOlderOpen: "olderOpen",
    };
    Object.entries(drillMap).forEach(
      ([fn, kind]) =>
        (window[fn] = (scope = {}) =>
          drill(
            kind,
            typeof scope === "string" ? { unit: scope } : scope,
          ).catch(fail)),
    );
    window.octaList = (kind, scope = {}) => drill(kind, scope).catch(fail);
    // Cluster stale drill (spec v2 D.8): the unit's stale leads grouped by SLM, ticked SLMs each
    // emailed their own leads (the Work now action), and any SLM's leads one tap away.
    window.openStaleDrill = (unit) => staleBySlm(unit).catch(fail);
    async function staleBySlm(unit) {
      if (!me.profile.patientDetail)
        return drill("pipeline", { unit, ageSubset: "stale", emailAs: "hco" });
      const filters = actionFilters("pipeline", { unit, ageSubset: "stale" });
      const d = modal(
        "Stale leads by SLM",
        "Open 14 days or more, as on today",
      );
      const status = element("p", "Loading…", d, { role: "status" });
      const rows = [];
      for (let page = 1; page <= 20; page++) {
        // filterQuery carries the global filters only: the stale subset is set here, as drill() does.
        const q = filterQuery(filters);
        q.set("ageSubset", "stale");
        q.set("page", String(page));
        q.set("pageSize", "500");
        const r = await request(api + "/drill/pipeline?" + q);
        if (!Array.isArray(r?.rows)) {
          status.textContent =
            "Not available right now. Try again in a moment.";
          return;
        }
        rows.push(...r.rows);
        if (!r.hasMore) break;
      }
      const groups = new Map();
      for (const row of rows) {
        const slm = row.slm || "(unassigned)";
        const g = groups.get(slm) ?? { slm, leads: 0, doctors: new Set() };
        g.leads++;
        if (row.doctor) g.doctors.add(row.doctor);
        groups.set(slm, g);
      }
      const list = [...groups.values()].sort(
        (a, b) => b.leads - a.leads || a.slm.localeCompare(b.slm),
      );
      status.textContent = list.length
        ? `${rows.length.toLocaleString("en-IN")} stale leads across ${list.length} SLMs`
        : "No stale leads";
      if (!list.length) return;
      const ticked = new Set();
      const table = element("table", null, d, { className: "metric-tbl" });
      const head = element("tr", null, element("thead", null, table));
      ["", "SLM", "Stale leads", "Doctors", ""].forEach((h) =>
        element("th", h, head),
      );
      const body = element("tbody", null, table);
      const canEmail =
        me.profile.exportAndEmail && me.profile.role !== "doctor";
      let send;
      for (const g of list) {
        const tr = element("tr", null, body);
        const box = element("input", null, element("td", null, tr), {
          type: "checkbox",
          disabled: !canEmail || g.slm === "(unassigned)",
          onchange: (e) => {
            if (e.target.checked) ticked.add(g.slm);
            else ticked.delete(g.slm);
            if (send) send.disabled = !ticked.size;
          },
        });
        box.setAttribute("aria-label", "Select " + g.slm);
        element("td", g.slm, tr);
        element("td", g.leads.toLocaleString("en-IN"), tr);
        element("td", String(g.doctors.size), tr);
        element("button", "View leads", element("td", null, tr), {
          type: "button",
          className: "q-link",
          onclick: () =>
            drill("pipeline", {
              unit,
              ageSubset: "stale",
              ...(g.slm === "(unassigned)" ? {} : { slm: g.slm }),
              title: "Stale leads — " + g.slm,
            }).catch(fail),
        });
      }
      if (canEmail)
        send = element("button", "✉ Email ticked SLMs their stale leads", d, {
          type: "button",
          className: "mx-action",
          disabled: true,
          onclick: () =>
            composeAction("workNow", {
              kind: "pipeline",
              unit,
              scope: { ageSubset: "stale" },
              slms: [...ticked],
            }).catch(fail),
        });
    }
    // A list's row names its own unit, which under All units is the only one the draft can use.
    // This patient only, where the list shows the UHID; the server sends it to the lead's own SLM.
    // The third argument is a unit key (patient lists), an SLM name (the Work now panel), or
    // { slm, unit, uhid }. An SLM narrows to that SLM's stale leads.
    window.askFollowUp = (department, doctor, third, uhid) => {
      const o =
        third && typeof third === "object"
          ? third
          : typeof third === "string" &&
              third &&
              !me?.units?.some((u) => u.key === third)
            ? { slm: third }
            : { unit: third };
      const one = o.uhid ?? uhid;
      return composeAction("followup", {
        kind: "pipeline",
        ...(o.unit ? { unit: o.unit } : {}),
        scope: {
          department,
          ...(doctor ? { doctor } : {}),
          ...(o.slm ? { slm: o.slm, ageSubset: "stale" } : {}),
        },
        ...(typeof one === "string" && one ? { uhids: [one] } : {}),
      });
    };
    // Every modal key resolves: a patient list where the server has one, and a
    // plain unavailable message where the source is not validated. A key never
    // silently opens a broader list.
    const MODAL_TITLES = {
      capnotbilled: {
        title: "Recon — captured but not billed",
        sub: "Direct revenue recovery list",
      },
      billednotcap: {
        title: "Recon — billed but not captured",
        sub: "OPDs billed in HIS with no CarePro digitisation",
      },
      notattempted: {
        title: "Leads on which call not attempted",
        sub: "Advised leads with follow-up status",
      },
      movehosp: { title: "Moved to another hospital" },
      stalehot: {
        title: "Stale high-value leads",
        sub: "Open 14 days or more",
      },
    };
    const MODAL_SOURCE_GAPS = {};
    window.openModal = (key) => {
      const kind = {
        reconcile: "recon",
        capnotbilled: "capNotBilled",
        billednotcap: "billedNotCap",
        leadlost: "lost",
        slmcalls: "calls",
        notattempted: "calls",
        slmconv: "converted",
        pipefull: "pipeline",
      }[key];
      if (kind) return drill(kind, { ...MODAL_TITLES[key] }).catch(fail);
      if (key === "movehosp")
        return drill("lost", {
          reasonGroup: "Move to Another Hospital",
          ...MODAL_TITLES[key],
        }).catch(fail);
      // KPI sheet K25: advised leads by source, with each source's share of advised.
      if (key === "leadsource") {
        const rows =
          window.octaLeadSourceRows?.() ?? payload?.db?.conversion?.leadSource;
        const d = modal("Lead source", "Advised leads in this window");
        if (!Array.isArray(rows) || !rows.length) {
          element("div", "Not available for this selection.", d, {
            className: "no-access",
          });
          return Promise.resolve();
        }
        const base = rows.reduce((n, r) => n + (Number(r[1]) || 0), 0);
        const table = element("table", null, d, { className: "metric-tbl" });
        const head = element("tr", null, element("thead", null, table));
        ["Lead source", "Advised leads", "Share of advised"].forEach((h) =>
          element("th", h, head),
        );
        const body = element("tbody", null, table);
        rows.forEach(([name, n]) => {
          const tr = element("tr", null, body);
          // A source opens its advised patients, under the page's filters.
          element("button", String(name), element("td", null, tr), {
            type: "button",
            className: "q-link",
            onclick: () =>
              drill("advised", {
                leadSource: String(name),
                title: "Advised leads — " + name,
                sub: "Lead source: " + name,
              }).catch(fail),
          });
          element("td", Number(n).toLocaleString("en-IN"), tr);
          element(
            "td",
            base
              ? ((Number(n) / base) * 100).toFixed(2) + "%"
              : "Not available",
            tr,
          );
        });
        return Promise.resolve();
      }
      // OPP's leakage tile: advised for a procedure, not marked converted by the unit (D-06).
      if (key === "oppleak")
        return drill("opp", {
          listStatus: "Not converted",
          title: "OPP advised, not converted",
          sub: "Advised for an outpatient procedure, not marked converted by the unit",
        }).catch(fail);
      if (key === "stalehot")
        return drill("pipeline", {
          ageSubset: "stale",
          ...MODAL_TITLES[key],
        }).catch(fail);
      const [title, why] = MODAL_SOURCE_GAPS[key] || [
        "Patient list",
        "Not available yet because this list's source isn't mapped yet.",
      ];
      const d = modal(title);
      element("div", why, d, { className: "no-access" });
      return Promise.resolve();
    };
    const actions = {
      emailOwner: (metric) => ["metricOwner", { metric }],
      workNowStale: () => [
        "workNow",
        { kind: "pipeline", scope: { ageSubset: "stale" } },
      ],
      emailStaleList: () => [
        "workNow",
        { kind: "pipeline", scope: { ageSubset: "stale" } },
      ],
      emailReconList: () => ["reconList", { kind: "recon" }],
      emailLostList: () => ["lostList", { kind: "lost" }],
      emailMissedCaptures: () => [
        "rowEmail",
        { rowRecipient: "Operations Head" },
      ],
      emailAdvDoctor: () => ["rowEmail", { rowRecipient: "Doctor" }],
      emailNeverCalled: () => ["rowEmail", { kind: "neverCalled" }],
    };
    Object.entries(actions).forEach(
      ([fn, plan]) =>
        (window[fn] = (argument) =>
          composeAction(
            ...plan(typeof argument === "string" ? argument : undefined),
          ).catch(fail)),
    );
    // Compliance alerts and row emails carry what the row showed; the composer never sends itself.
    window.octaAlert = (action, items) =>
      composeAction(action, { items }).catch(fail);
    window.octaRowEmail = (rowRecipient, item, unit) =>
      composeAction("rowEmail", {
        rowRecipient,
        items: [item],
        ...(unit ? { unit } : {}),
      }).catch(fail);
    window.emailHcoDirect = (unit, line) =>
      composeAction("hco", {
        ...(unit ? { unit } : {}),
        ...(line ? { items: [{ line }] } : {}),
      }).catch(fail);
    // One personalised email per HCO, each on its own unit, in one review window.
    window.emailAllHco = async (units = [], line = "") => {
      const list = units.length ? units : [undefined];
      let host;
      for (const unit of list)
        host = await composeAction("hco", {
          ...(unit ? { unit } : {}),
          ...(line ? { items: [{ line }] } : {}),
          ...(host ? { host } : {}),
        }).catch(fail);
    };
    window.testException = () =>
      compose("", "CarePro action — " + activeView(), "").catch(fail);
    window.sendMail = (to, subject, body) =>
      compose(to, subject, body).catch(fail);
    window.emailSpoc = (unit, subject, body) =>
      compose(
        payload.scope.units.find((u) => u.name === unit)?.spoc || "",
        subject,
        body,
      ).catch(fail);
    window.OCTA.sendLeads = (segment) =>
      composeAction("sendLeads", {
        kind: "pipeline",
        scope: /surg/i.test(segment)
          ? { casemix: "Surgical" }
          : /med/i.test(segment)
            ? { casemix: "Medical" }
            : {},
      }).catch(fail);
    Object.entries({
      downloadConvReport: "conversion",
      downloadCustomReport: "custom",
      exportReportXLS: "flash",
      exportMomXLS: "mom",
      downloadOppReport: "opp",
    }).forEach(
      ([fn, kind]) => (window[fn] = () => exportView(kind).catch(fail)),
    );
    window.downloadPipeUhid = (scope = {}) =>
      exportView("pipeline", scope).catch(fail);
    window.downloadOlderOpen = (scope = {}) =>
      exportView("olderOpen", scope).catch(fail);
    window.downloadLostList = (scope = {}) =>
      exportView("lost", scope).catch(fail);
    window.downloadCustomPDF = () =>
      exportView("custom", {}, "pdf").catch(fail);
    const oldSet = window.setPersona;
    window.setPersona = (p) => {
      if (p !== persona()) return;
      return oldSet(p);
    };
  }
  function persona() {
    return ["cxo", "admin"].includes(me.profile.role)
      ? "group"
      : me.profile.role === "cluster-head"
        ? "cluster"
        : "unit";
  }
  const ROLE_LABELS = {
    admin: "Administrator",
    cxo: "Group CXO",
    "cluster-head": "Cluster Head",
    "unit-head": "Unit Head",
    "ops-head": "Operations Head",
    "opd-manager": "OPD Manager",
    "slm-head": "SLM Head",
    finance: "Finance",
    slm: "SLM",
    coordinator: "Coordinator",
    "unit-user": "Unit User",
    doctor: "Doctor",
    // --- am-actions-ux --- Action MCP roles (users.ts ROLES, am-scope)
    "review-owner": "Review Owner",
    marketing: "Marketing",
    "medical-director": "Medical Director",
    "clinical-lead": "Clinical Lead",
    // --- end am-actions-ux ---
  };
  const friendlyRole = (role) => ROLE_LABELS[role] || "Team member";
  // v21's user pill. Settings and the Reports route follow the same access checks.
  function mountUserMenu() {
    const chip = document.querySelector(".window-chip");
    const wrap = element("div", null, null, { className: "octa-user" });
    (chip?.parentElement || document.querySelector(".mh-title-row"))?.prepend(
      wrap,
    );
    const pill = element("button", null, wrap, {
      type: "button",
      className: "ou-btn",
    });
    const role = friendlyRole(me.profile.role);
    element(
      "b",
      (me.profile.role === "doctor" && me.profile.doctorName) || me.displayName,
      pill,
    );
    element("span", "· " + role, pill);
    pill.title =
      ((me.profile.role === "doctor" && me.profile.doctorName) ||
        me.displayName) +
      " · " +
      role;
    pill.setAttribute("aria-haspopup", "true");
    pill.setAttribute("aria-expanded", "false");
    const menu = element("div", null, wrap, { className: "octa-menu" });
    const setOpen = (open) => {
      menu.className = open ? "octa-menu on" : "octa-menu";
      pill.setAttribute("aria-expanded", String(open));
    };
    pill.onclick = (e) => {
      e.stopPropagation();
      setOpen(!menu.className.includes(" on"));
    };
    document.addEventListener("click", () => setOpen(false));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") setOpen(false);
    });
    element("div", "Signed in", menu, { className: "om-h" });
    const detail = element("div", role, menu, { className: "om-d" });
    element(
      "div",
      ["cxo", "admin"].includes(me.profile.role)
        ? "Scope: all clusters"
        : me.profile.role === "cluster-head"
          ? "Scope: " + (me.clusters?.[0]?.label || "own cluster")
          : payload.scope.homeUnit,
      detail,
    );
    element("hr", null, menu);
    if (me.profile.admin && permitted("settings"))
      element("button", "Settings", menu, {
        type: "button",
        onclick: () => window.navTo("settings"),
      });
    // Leadership has no tab row and this page has no drill route yet.
    if (me.tabRow === false && permitted("reports"))
      element("button", "Reports", menu, {
        type: "button",
        onclick: () => window.go("reports"),
      });
    // WhatsApp (docs/whatsapp W3.3): every signed-in user's own consent. The dialog lives in
    // wa-recipients.js; a missing file leaves this button doing nothing.
    element("button", "My WhatsApp", menu, {
      type: "button",
      onclick: () => window.OCTA_WA_RECIPIENTS?.openMine?.(),
    });
    element("button", "Log out", menu, {
      type: "button",
      onclick: async () => {
        try {
          await request("/auth/logout", { method: "POST", body: "{}" });
          location.reload();
        } catch (e) {
          fail(e);
        }
      },
    });
  }
  // A reset link opens the site with ?reset=<token>: read it once, then take it out of the address.
  function resetTokenFromAddress() {
    const where = window.location;
    if (!where?.search) return null;
    const params = new URLSearchParams(where.search);
    if (!params.has("reset")) return null;
    const token = params.get("reset");
    params.delete("reset");
    const rest = params.toString();
    window.history?.replaceState?.(
      window.history.state,
      "",
      where.pathname + (rest ? "?" + rest : "") + where.hash,
    );
    return token;
  }
  async function boot() {
    const resetToken = resetTokenFromAddress();
    if (resetToken !== null) {
      resetPassword(resetToken);
      return;
    }
    try {
      show("Loading session…");
      const session = await request("/auth/session");
      if (!session.principal) {
        login();
        return;
      }
      me = await request(api + "/me");
      if (!Array.isArray(me.pages) || !me.units?.length)
        throw new Error("No CarePro access assigned");
      window.OCTA_PRINCIPAL = session.principal;
      window.OCTA_PROFILE = me.profile;
      // Downloaded while the figures are read, so the files below run from memory, in the same order,
      // instead of one round trip each after the figures arrive (lane-perf, about 0.7 s a load).
      for (const name of [
        "octa-app.js",
        "wa-admin.js",
        "wa-connection.js",
        "wa-templates.js",
        "wa-recipients.js",
        "wa-triggers.js",
        "wa-alerts.js",
      ])
        element("link", null, document.head, {
          rel: "preload",
          as: "script",
          href: base + "/octa/" + name,
        });
      payload = await refetch();
      window.OCTA_PAYLOAD = payload;
      await new Promise((resolve, reject) => {
        element("script", null, document.body, {
          src: base + "/octa/octa-app.js",
          onload: resolve,
          onerror: () => reject(new Error("Application unavailable")),
        });
      });
      // Settings → WhatsApp (docs/whatsapp): its own files, after the app and before the first
      // render. A missing one leaves that tab empty; it never stops the app.
      const WA_SCRIPTS = [
        "wa-admin.js",
        "wa-connection.js",
        "wa-templates.js",
        "wa-recipients.js",
        "wa-triggers.js",
        "wa-alerts.js",
      ];
      element("link", null, document.head, {
        rel: "stylesheet",
        href: base + "/octa/wa.css",
      });
      for (const name of WA_SCRIPTS)
        await new Promise((resolve) => {
          element("script", null, document.body, {
            src: base + "/octa/" + name,
            onload: resolve,
            onerror: resolve,
          });
        });
      hooks();
      const landing = landingView(me.landing);
      current = landing;
      await window.OCTA_RENDER(payload, {
        persona: persona(),
        view: landing === "doctor" ? "command" : landing,
        render: landing !== "doctor",
        refetch,
      });
      if (landing === "doctor") await doctor();
      document.querySelectorAll(".nav-btn").forEach((b) => {
        const v =
          b.dataset.view ||
          b.dataset.v ||
          b.getAttribute("onclick")?.match(/['"]([^'"]+)['"]/)?.[1];
        // Leadership has no tab row and reaches pages by drilling (PRD); Reports
        // has no drill route yet, so it stays on the row until the UI adds one.
        b.hidden = !permitted(v) || me.tabRow === false;
      });
      // v21: leadership has no tab row. A row of one is not a row either.
      const shownTabs = [...document.querySelectorAll(".nav-btn")].filter(
        (b) => !b.hidden,
      );
      const tabs = document.querySelector("nav.tabs");
      if (tabs) tabs.hidden = shownTabs.length < 2;
      // The client's own logo, once its file is beside the app: data-logo names it (body.html).
      const brand = document.querySelector("#brand");
      if (brand?.dataset?.logo) {
        const logo = document.querySelector("#brand-logo");
        logo.src = base + "/octa/" + brand.dataset.logo;
        logo.hidden = false;
        document.querySelector("#brand-name").hidden = true;
      }
      mountUserMenu();
      // --- am-workspace --- Actions workspace (docs/action-mcp/lanes/am-workspace.md): its own
      // ws-*.js files and ws.css; ws-app.js adds the nav entry and the #ws/… routes. Loaded in
      // the background after boot, as modules (each sets its window.OCTA_WS_* global), so the
      // app's own script order is unchanged; a missing file leaves the workspace out and never
      // holds up or stops the app.
      // Switched by setting workspace.enabled (on/off, default off; lane am-ledger-tools), read
      // from the ledger's own /me. Local hosts always load it. Never holds up the app.
      const local = (() => {
        try {
          return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
        } catch {
          return false;
        }
      })();
      void (async () => {
        if (!local) {
          const me = await request("/api/octa/ws/me").catch(() => null);
          if (!me || me.workspaceEnabled !== true) return;
        }
        element("link", null, document.head, {
          rel: "stylesheet",
          href: base + "/octa/ws.css",
        });
        for (const name of [
          "ws-api.js",
          "ws-ui.js",
          "ws-app.js",
          "ws-ops.js",
          "ws-day.js",
          "ws-board.js",
          "ws-action.js",
          "ws-raise.js",
          "ws-review.js",
          "ws-settings.js",
          "ws-prefs.js",
          // --- am-journey-ui --- journeys, approval, results and conversations
          "ws-journey.js",
          // --- end am-journey-ui ---
          // --- am-admin-gaps --- CRM changes and the rules page
          "ws-changes.js",
          "ws-rules.js",
          // --- end am-admin-gaps ---
          // --- am-journey-gaps --- the patient templates page
          "ws-templates.js",
          // --- end am-journey-gaps ---
          // --- am-worklist-ui --- my worklist and the unit worklist
          "ws-worklist.js",
          // --- end am-worklist-ui ---
          "ws-gallery.js",
        ])
          await import(base + "/octa/" + name).catch(() => {});
        await window.OCTA_WS?.mount?.();
      })().catch(() => {});
      // --- end am-workspace ---
      document.body?.classList?.remove?.("octa-booting");
      show("");
    } catch (e) {
      if (e.status !== 401) {
        fail(e);
        // The tabs and filters need the application; without it they would do nothing.
        if (typeof window.OCTA_RENDER !== "function") {
          document.body?.classList?.add?.("octa-boot-failed");
          for (const id of ["window-label", "dp-label"]) {
            const el = document.getElementById(id);
            if (el) el.textContent = "";
          }
        }
        problem("boot", "the page", "", () => {
          document.body?.classList?.remove?.("octa-boot-failed");
          return boot();
        });
      }
    }
  }
  window.OCTA = {
    request,
    store,
    // Whether a page's tables have answered for the payload on screen.
    sectionLoaded: (view) => sections.get(payload)?.get(view) != null,
    // Combined units this user holds whole, for the Unit filter's sub-filter (octa-app.js).
    unitGroups: () => me?.unitGroups || [],
    filterNotes: () => me?.filterNotes || {},
    canAccessSettings: () => !!me?.profile.admin && permitted("settings"),
    permitted: (view) => !!permitted(view),
    refetch,
    drill,
    compose,
    composeAction,
    listTotal,
    listSummary,
    exportView,
    reports,
    // A page filter on Conversion or SLM recounts from another page's table.
    loadSection: (view) => loadOtherSection(view),
    hasProblem: (key) => problems.has(key),
    // Whether a read that ran out of time ("core", or "section:<view>") is still being asked again.
    filling: (key) => isFilling(key),
    // The notice's own Retry, from the place on the page that failed.
    retryProblem: (key) => {
      const p = problems.get(key);
      if (!p) return false;
      problems.delete(key);
      paintNotice();
      void p.retry();
      return true;
    },
    userId: () => window.OCTA_PRINCIPAL?.userId ?? null,
    // A table on screen as an Excel file (Command Center's Main KPI and CONGO tables).
    saveTableXlsx,
    tableXlsx,
    // Whether this viewer may download a list (exportView's own check, asked before drawing a button).
    canExport: () =>
      !!me?.profile?.exportAndEmail && me.profile.role !== "doctor",
    // The Pipeline page's patient list at one focus (drill kind pipelineFocus), highest value first.
    pipelineFocusList: async ({ focus, challenge, slm }) => {
      if (!me.profile.patientDetail)
        throw new Error("Patient detail is not authorized");
      const q = filterQuery(window.OCTA_RENDER.filters());
      q.set("focus", focus);
      if (challenge != null) q.set("challenge", challenge);
      if (slm != null) q.set("slm", slm);
      q.set("pageSize", "500");
      return request(api + "/drill/pipelineFocus?" + q);
    },
    // Command Center's doctor drill-down: one table row's specialties or doctors, read when opened.
    overviewDrill: async (params) => {
      const q = filterQuery({
        ...window.OCTA_RENDER.filters(),
        casemix: "All",
      });
      Object.entries(params).forEach(([key, value]) => {
        if (value != null) q.set(key, String(value));
      });
      const res = await request(api + "/section/overview?" + q);
      validate({ ...payload, sectionCheck: res });
      return res;
    },
    // Payor Wise Conversion with its Department or Doctor filter, or a table row opened: read when asked.
    payorwise: async (params) => {
      const q = filterQuery({
        ...window.OCTA_RENDER.filters(),
        casemix: "All",
        payor: "All",
      });
      Object.entries(params).forEach(([key, value]) => {
        if (value != null && value !== "") q.set(key, String(value));
      });
      const res = await request(api + "/section/payorwise?" + q);
      validate({ ...payload, sectionCheck: res });
      return res;
    },
    // PRD:419: the tiles under a page filter, counted by the server.
    sectionCards: async (view, pageFilter) => {
      const selected = window.OCTA_RENDER.filters();
      const q = filterQuery({
        ...selected,
        casemix: ["conversion", "advised", "pipeline", "slm"].includes(view)
          ? selected.casemix
          : "All",
      });
      Object.entries(pageFilter).forEach(([key, value]) => q.set(key, value));
      const res = await request(api + "/section/" + view + "?" + q);
      // The Conversion page's Lead Source chart narrows with the same page filters as the tiles.
      return res.cards
        ? {
            ...res.cards,
            leadSource: res.patch?.db?.conversion?.leadSource ?? null,
          }
        : null;
    },
  };
  let staffRequest = 0;
  // Returns the accounts it drew, so a caller can tell whether one is there. { highlight } marks
  // the account just added and brings it into view.
  async function staffDirectory(options) {
    const highlight =
      typeof options?.highlight === "string" ? options.highlight : null;
    const root = document.getElementById("staff-directory");
    if (!root || !me?.profile.admin || !permitted("settings")) return;
    const requestId = ++staffRequest;
    root.replaceChildren();
    const status = element("p", "Loading staff directory…", root);
    status.setAttribute("role", "status");
    try {
      const { users } = await request(api + "/users", { cache: "no-store" });
      if (
        !root.isConnected ||
        requestId !== staffRequest ||
        !permitted("settings")
      )
        return;
      root.replaceChildren();
      // One toolbar: the status words and Refresh on one line.
      const bar = element("div", null, root, { className: "set-row" });
      bar.append(status);
      status.textContent = users.length ? "" : "No staff accounts found.";
      element("button", "Refresh directory", bar, {
        type: "button",
        onclick: () => staffDirectory(),
      });
      if (!users.length) return users;
      // The table scrolls in its own frame on a phone.
      const wrap = element("div", null, root, { className: "tbl-wrap" });
      const table = element("table", null, wrap);
      const header = element("tr", null, element("thead", null, table));
      ["User", "Role", "Units", "Pages", "Status", "Action"].forEach((name) =>
        element("th", name, header),
      );
      const unitName = (key) =>
        me.units.find((u) => u.key === key)?.label || key;
      const body = element("tbody", null, table);
      users.forEach((record) => {
        const row = element("tr", null, body);
        [
          record.displayName + " (" + record.userId + ")",
          friendlyRole(record.role),
          [
            ...new Set(
              (record.unitKeys || []).map(
                (k) => togetherGroup(k)?.label || unitName(k),
              ),
            ),
          ].join(", ") ||
            record.clusterKey ||
            "All units",
          record.pages?.join(", ") || "Role default",
          record.disabled ? "Disabled" : "Enabled",
        ].forEach((value) => element("td", value, row));
        const actions = element("td", null, row, { className: "staff-act" });
        element("button", "Edit", actions, {
          type: "button",
          onclick: () => editStaff(record, status, users),
        });
        // Not on your own row: deleting yourself is refused, and a reset would sign you out
        // mid-way (use Forgot password on the sign-in page for your own).
        if (record.userId !== window.OCTA_PRINCIPAL?.userId) {
          element("button", "Reset password", actions, {
            type: "button",
            onclick: () => resetStaffPassword(record, status),
          });
          element("button", "Delete", actions, {
            type: "button",
            onclick: () => deleteStaff(record, status),
          });
        }
        if (record.userId === highlight) {
          row.className = "row-new";
          row.setAttribute("aria-current", "true");
          status.textContent =
            "Added " + record.displayName + " (" + record.userId + ").";
          row.scrollIntoView?.({ block: "nearest" });
        }
      });
      return users;
    } catch (e) {
      if (requestId !== staffRequest) return;
      status.textContent = e.message;
      element("button", "Retry", root, {
        type: "button",
        onclick: () => staffDirectory(),
      });
    }
  }
  window.OCTA.staffDirectory = staffDirectory;
  let historyRequest = 0;
  async function targetHistory(cursor) {
    const root = document.getElementById("target-history");
    if (!root || !me?.profile.admin || !permitted("settings")) return;
    const id = ++historyRequest;
    const status =
      root.querySelector('[role="status"]') || element("p", "", root);
    status.setAttribute("role", "status");
    const more = root.querySelector("button");
    if (more) more.disabled = true;
    status.textContent = "Loading target history…";
    try {
      const page = await request(
        api +
          "/settings/targets/history" +
          (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
      );
      if (id !== historyRequest || !root.isConnected || !permitted("settings"))
        return;
      if (page.key !== "targets" || !Array.isArray(page.versions))
        throw new Error("Invalid target history");
      if (!cursor) root.replaceChildren(status);
      else more?.remove();
      const list = root.querySelector("ol") || element("ol", null, root);
      for (const item of page.versions) {
        const state = item.approval?.state ?? item.approval;
        const approval =
          state === "approved"
            ? "approved"
            : state === "revoked"
              ? "revoked"
              : "not recorded";
        element(
          "li",
          "Version " +
            String(item.version ?? "unknown") +
            " · " +
            String(item.updatedBy ?? "unknown actor") +
            " · " +
            String(
              (item.updatedAt && window.octaDay?.(item.updatedAt)) ??
                item.updatedAt ??
                "unknown time",
            ) +
            " · " +
            approval,
          list,
        );
      }
      status.textContent = page.versions.length
        ? "Target history loaded."
        : cursor
          ? "No more target versions."
          : "No target versions recorded.";
      if (page.nextCursor)
        element("button", "Load more history", root, {
          type: "button",
          onclick: () => targetHistory(page.nextCursor),
        });
    } catch (e) {
      if (id !== historyRequest || !root.isConnected) return;
      status.textContent = e.message;
      if (more) more.disabled = false;
      else
        element("button", "Retry history", root, {
          type: "button",
          onclick: () => targetHistory(cursor),
        });
    }
  }
  window.OCTA.targetHistory = targetHistory;
  function editStaff(record, status, directory = []) {
    if (!me?.profile.admin || !permitted("settings")) return;
    const dialog = modal(
      "Edit " + record.userId + " · version " + record.version,
    );
    const form = element("form", null, dialog);
    const field = (label, value, type = "text") => {
      const wrapper = element("label", label + " ", form);
      const input = element("input", null, wrapper, {
        type,
        value: value || "",
      });
      return input;
    };
    const name = field("Display name", record.displayName);
    name.required = true;
    const email = field("Email", record.email, "email");
    const phone = field("Phone (mobile, for sign-in)", record.phone, "tel");
    const roleLabel = element("label", "Role ", form);
    const role = element("select", null, roleLabel);
    const roles = [
      "admin",
      "cxo",
      "cluster-head",
      "unit-head",
      "ops-head",
      "opd-manager",
      "slm-head",
      "finance",
      "slm",
      "coordinator",
      "unit-user",
      "doctor",
      // --- am-actions-ux ---
      "review-owner",
      "marketing",
      "medical-director",
      "clinical-lead",
      // --- end am-actions-ux ---
    ];
    roles
      .filter((r) => (r === "admin") === (record.role === "admin"))
      .forEach((r) => {
        const option = element("option", friendlyRole(r), role, { value: r });
        option.selected = r === record.role;
      });
    const clusterLabel = element("label", "Cluster ", form);
    const cluster = element("select", null, clusterLabel);
    element("option", "None", cluster, { value: "" });
    me.clusters.forEach((c) => {
      const option = element("option", c.label, cluster, { value: c.key });
      option.selected = c.key === record.clusterKey;
    });
    const doctor = field("Doctor name", record.doctorName);
    const slm = field("SLM name, as on leads", record.slmName);
    // --- am-actions-ux --- Action MCP: who this person reports to (escalations) and how they are told
    const reportsLabel = element("label", "Reports to (for actions) ", form);
    const reportsTo = element("select", null, reportsLabel);
    element("option", "Nobody set (cluster head, else Group CEO)", reportsTo, {
      value: "",
    });
    directory
      .filter((u) => u.userId !== record.userId && !u.disabled)
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .forEach((u) => {
        const option = element(
          "option",
          u.displayName + " · " + friendlyRole(u.role),
          reportsTo,
          { value: u.userId },
        );
        option.selected = u.userId === record.reportsTo;
      });
    const channelLabel = element("label", "Action notices by ", form);
    const channel = element("select", null, channelLabel);
    [
      ["email", "Email"],
      ["whatsapp", "WhatsApp"],
      ["both", "WhatsApp and email"],
    ].forEach(([value, label]) => {
      const option = element("option", label, channel, { value });
      option.selected = value === (record.channel || "email");
    });
    // --- end am-actions-ux ---
    const checks = (title, entries, selected) => {
      const box = element("fieldset", null, form);
      element("legend", title, box);
      return entries.map(([key, label]) => {
        const wrapper = element("label", label + " ", box);
        return [
          key,
          element("input", null, wrapper, {
            type: "checkbox",
            checked: selected.includes(key),
          }),
        ];
      });
    };
    // Owner 2026-12-09: a `together` pair (Banjara Hills with COPC, Vizag) is one choice here and saves as both.
    const held = record.unitKeys || [];
    const unitEntries = [];
    me.units.forEach((u) => {
      const pair = togetherGroup(u.key);
      if (!pair) return unitEntries.push([u.key, u.label, [u.key]]);
      if (unitEntries.some(([key]) => key === pair.key)) return;
      unitEntries.push([pair.key, pair.label, pair.members.map((m) => m.key)]);
    });
    const units = checks(
      "Units",
      unitEntries.map(([key, label]) => [key, label]),
      unitEntries
        .filter(([, , members]) => members.some((k) => held.includes(k)))
        .map(([key]) => key),
    );
    const pageKeys = [
      "command-center",
      "compliance",
      "conversion",
      "advised",
      "pipeline",
      "slm",
      "reports",
      "doctor",
      "settings",
    ];
    // Owner 2026-12-09: the ticked pages are the account's pages, whatever its role. With none saved
    // yet, the boxes show what the role gives today, so saving changes nothing unless a box is changed.
    const roleDefault = (r) =>
      r === "doctor"
        ? ["doctor"]
        : pageKeys.filter(
            (p) =>
              (p !== "command-center" ||
                [
                  "admin",
                  "cxo",
                  "cluster-head",
                  "unit-head",
                  "ops-head",
                ].includes(r)) &&
              (p !== "settings" || r === "admin"),
          );
    const pages = checks(
      "Pages (the ticked pages are what this user sees)",
      pageKeys
        .filter((p) => p !== "settings" || record.role === "admin")
        .map((p) => [p, p]),
      record.pages || roleDefault(record.role),
    );
    const disabled = field("Disabled", "", "checkbox");
    disabled.checked = !!record.disabled;
    const message = element("p", "", form);
    message.setAttribute("role", "status");
    const save = element("button", "Save changes", form, { type: "submit" });
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const user = {
        role: role.value,
        displayName: name.value.trim(),
        disabled: disabled.checked,
      };
      if (email.value.trim()) user.email = email.value.trim();
      if (phone.value.trim()) {
        if (!phoneDigits(phone.value)) {
          message.textContent = PHONE_RULE;
          return;
        }
        user.phone = phoneDigits(phone.value);
      }
      const chosenUnits = units
        .filter(([, input]) => input.checked)
        .flatMap(([key]) => unitEntries.find(([k]) => k === key)?.[2] || [key]);
      if (chosenUnits.length) user.unitKeys = chosenUnits;
      if (cluster.value) user.clusterKey = cluster.value;
      if (doctor.value.trim()) user.doctorName = doctor.value.trim();
      if (slm.value.trim()) user.slmName = slm.value.trim();
      user.pages = pages
        .filter(([, input]) => input.checked)
        .map(([key]) => key);
      // --- am-actions-ux ---
      if (reportsTo.value) user.reportsTo = reportsTo.value;
      if (channel.value !== "email" || record.channel)
        user.channel = channel.value;
      if (user.channel && user.channel !== "email" && !user.phone) {
        message.textContent =
          "WhatsApp notices need a mobile number. Add the phone, or choose Email.";
        return;
      }
      // --- end am-actions-ux ---
      if (
        (role.value === "cluster-head" && !user.clusterKey) ||
        (!["admin", "cxo", "cluster-head"].includes(role.value) &&
          !chosenUnits.length) ||
        (role.value === "doctor" && !user.doctorName) ||
        (role.value === "slm" && !user.slmName)
      ) {
        message.textContent =
          "Select the required cluster, units, doctor name or SLM name for this role.";
        return;
      }
      save.disabled = true;
      message.textContent = "Saving…";
      try {
        await request(api + "/users/" + encodeURIComponent(record.userId), {
          method: "PUT",
          body: JSON.stringify({ user, expectedVersion: record.version }),
        });
        dialog.close();
        status.textContent = "Saved. Refreshing staff directory…";
        await staffDirectory();
      } catch (e) {
        message.textContent =
          contactClash(e) ||
          actionFieldClash(e) ||
          (e.status === 409
            ? "Version stale: another admin changed this account. Close and reload the directory before editing."
            : e.message);
      } finally {
        save.disabled = false;
      }
    };
    dialog.showModal();
  }
  // Same rule as the API: an Indian mobile, with +91, 91 or 0 in front, spaces or dashes allowed.
  const PHONE_RULE =
    "Phone: a 10-digit mobile number (+91, spaces and dashes are fine).";
  function phoneDigits(value) {
    return (
      /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(
        String(value).replace(/[\s-]/g, ""),
      )?.[1] || ""
    );
  }
  window.OCTA.phoneDigits = phoneDigits;
  // Email and phone each belong to one account, since either can be typed to sign in.
  function contactClash(e) {
    return e?.body?.error === "email_in_use"
      ? "Another account already has this email. Each email can belong to one account."
      : e?.body?.error === "phone_in_use"
        ? "Another account already has this phone number. Each number can belong to one account."
        : "";
  }
  window.OCTA.contactClash = contactClash;
  // --- am-actions-ux --- the server's reportsTo / channel checks (users.ts actionFieldsProblem)
  function actionFieldClash(e) {
    return (
      {
        whatsapp_needs_phone:
          "WhatsApp notices need a mobile number on the account. Add the phone, or choose Email.",
        reports_to_self: "A person can't report to themselves.",
        reports_to_unknown:
          "The manager picked is not an enabled account. Pick someone else.",
        reports_to_loop:
          "That would make a loop: the manager already reports, through others, to this person.",
      }[e?.body?.error] || ""
    );
  }
  window.OCTA.actionFieldClash = actionFieldClash;
  // --- end am-actions-ux ---
  function resetStaffPassword(record, status) {
    if (!me?.profile.admin || !permitted("settings")) return;
    const dialog = modal(
      "Reset password",
      record.displayName + " · " + record.userId,
    );
    const form = element("form", null, dialog);
    element(
      "p",
      "Their current sign-ins end once the new password is set.",
      form,
    );
    let mode = "temporary";
    if (record.email && !record.disabled)
      element("button", "Email a reset link", form, {
        type: "submit",
        onclick: () => (mode = "email"),
      });
    else
      element(
        "p",
        record.disabled
          ? "This account is disabled, so no reset link is sent. You can still set a temporary password."
          : "No email on this account, so a reset link can't be sent. Add one with Edit, or set a temporary password.",
        form,
      );
    element("button", "Set a temporary password", form, {
      type: "submit",
      onclick: () => (mode = "temporary"),
    });
    const message = element("p", "", form);
    message.setAttribute("role", "status");
    form.onsubmit = async (event) => {
      event.preventDefault();
      const buttons = [...form.querySelectorAll("button")];
      if (buttons.some((b) => b.disabled)) return;
      buttons.forEach((b) => (b.disabled = true));
      message.textContent = mode === "email" ? "Sending…" : "Setting…";
      try {
        const r = await request(
          api + "/users/" + encodeURIComponent(record.userId) + "/password",
          { method: "POST", body: JSON.stringify({ mode }) },
        );
        if (mode === "email") {
          form.replaceChildren(
            element(
              "p",
              "Reset link sent to " +
                r.emailed +
                ". It works once and expires in 30 minutes.",
            ),
          );
        } else {
          form.replaceChildren();
          element(
            "p",
            "Temporary password for " +
              record.userId +
              ". Copy it now: it won't be shown again. They sign in with it, and can set their own with Forgot password.",
            form,
          );
          const shown = element(
            "input",
            null,
            element("label", "Temporary password", form),
            {
              type: "text",
              value: r.temporaryPassword,
              readOnly: true,
              autocomplete: "off",
            },
          );
          shown.setAttribute("aria-label", "Temporary password");
          const copied = element("p", "", form);
          copied.setAttribute("role", "status");
          element("button", "Copy", form, {
            type: "submit",
          });
          form.onsubmit = async (e) => {
            e.preventDefault();
            try {
              await navigator.clipboard.writeText(shown.value);
              copied.textContent = "Copied.";
            } catch {
              shown.select?.();
              copied.textContent = "Select the password and copy it.";
            }
          };
        }
        status.textContent = "";
        // The record's version moved on; a fresh directory keeps Edit from going stale.
        void staffDirectory();
      } catch (e) {
        buttons.forEach((b) => (b.disabled = false));
        message.textContent =
          e.body?.error === "no_email"
            ? "No email on this account. Add one with Edit, or set a temporary password."
            : e.body?.error === "no_site_address"
              ? "The site address isn't configured, so a link can't be made. Set a temporary password instead."
              : e.status === 409
                ? "This account changed meanwhile. Close, refresh the directory and try again."
                : e.status === 404
                  ? "This account no longer exists."
                  : e.status === 503 && mode === "email"
                    ? "The email couldn't be sent. Please try again shortly."
                    : "This can't be done right now. Please try again shortly.";
      }
    };
  }
  function deleteStaff(record, status) {
    if (!me?.profile.admin || !permitted("settings")) return;
    const dialog = modal(
      "Delete account",
      record.displayName + " · " + record.userId,
    );
    const form = element("form", null, dialog);
    element(
      "p",
      "This removes the account and its sign-in for good. It can't be undone; the change log keeps a record. To stop access but keep the account, use Edit and tick Disabled.",
      form,
    );
    // Labels are styled in capitals, which showed "TYPE AYUSH" for the user ID "ayush" and kept the
    // button locked for anyone typing what they saw. The ID shows as it is, and any case is accepted:
    // user IDs are lowercase by rule (users.ts userIdSchema).
    const confirmLabel = element(
      "label",
      "Type " + record.userId + " to confirm",
      form,
    );
    if (confirmLabel.style) confirmLabel.style.textTransform = "none";
    const typed = element("input", null, confirmLabel, {
      type: "text",
      autocomplete: "off",
      autocapitalize: "off",
      spellcheck: false,
    });
    const confirmed = () =>
      typed.value.trim().toLowerCase() === record.userId.toLowerCase();
    const go = element("button", "Delete account", form, {
      type: "submit",
      className: "danger",
      disabled: true,
    });
    typed.oninput = () => (go.disabled = !confirmed());
    const message = element("p", "", form);
    message.setAttribute("role", "status");
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (go.disabled || !confirmed()) return;
      go.disabled = true;
      message.textContent = "Deleting…";
      try {
        await request(api + "/users/" + encodeURIComponent(record.userId), {
          method: "DELETE",
        });
        dialog.close();
        status.textContent = "Deleted " + record.userId + ".";
        await staffDirectory();
      } catch (e) {
        go.disabled = false;
        message.textContent =
          e.body?.error === "cannot_delete_self"
            ? "You can't delete your own account."
            : e.body?.error === "last_admin"
              ? "This is the last active admin. Add another admin before deleting this one."
              : e.status === 409
                ? "This account changed meanwhile. Close, refresh the directory and try again."
                : e.status === 404
                  ? "This account no longer exists."
                  : "This can't be done right now. Please try again shortly.";
      }
    };
    typed.focus?.();
  }
  document.addEventListener("octa:rendered", () => {
    if (payload && pendingLate.has(payload)) void startLate(payload);
    const root = document.getElementById("view-reports");
    if (
      root &&
      !root.querySelector("[data-saved-reports]") &&
      permitted("reports")
    ) {
      // In the Reports toolbar, beside Download Excel; under the page only if that is missing.
      const download = root.querySelector('[onclick^="exportReportXLS"]');
      const b = element("button", "Saved / shared reports", null, {
        onclick: () => reports().catch(fail),
      });
      b.dataset.savedReports = "true";
      if (download) download.after(b);
      else root.append(b);
    }
  });
  // Capture phase: a tap on the card's ⓘ, status chip or mini graph must never
  // fire the card's own navigation.
  const cardPart = (e) =>
    e.target?.closest?.(".info[data-tip],.k-status[data-tip],.k-spark");
  const openCardPart = (part, e) => {
    e.stopPropagation();
    e.preventDefault();
    if (part.classList.contains("k-spark")) window.octaOpenTrend?.(part);
    else window.octaShowDefinition?.(part);
  };
  document.addEventListener(
    "click",
    (e) => {
      const part = cardPart(e);
      if (part) openCardPart(part, e);
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      const part = (e.key === "Enter" || e.key === " ") && cardPart(e);
      if (part) openCardPart(part, e);
    },
    true,
  );
  window.addEventListener("unhandledrejection", (e) => {
    if (e.reason?.name === "AbortError") return;
    e.preventDefault();
    fail(e.reason);
  });
  boot();
})();
