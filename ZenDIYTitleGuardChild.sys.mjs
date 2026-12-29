/*
 * ZenDIY 0.2.8 - TWP page-title protection.
 * Runs as a JSWindowActorChild in the page's own content process.
 * The early content-document-global-created observer is used because its
 * subject is a Window, which is suitable for a JSWindowActor. The actor then
 * watches the document tree until <head>/<title> exists and marks the title
 * before TWP's document_end content script runs.
 */

const LOG_PREFIX = "[ZenDIY][TitleGuard]";
const USE_ORIGINAL_TITLE_PREF = "mod.zendiy.bookmark_use_original_title";
const GUARD_ATTRIBUTE = "data-zendiy-title-guard";
const documentStates = new WeakMap();

const Services = ChromeUtils.importESModule(
	"resource://gre/modules/Services.sys.mjs"
).Services;

function log(...args) {
	try { console.info(LOG_PREFIX, ...args); } catch (_) {}
}

function warn(...args) {
	try { console.warn(LOG_PREFIX, ...args); } catch (_) {}
}

function shouldProtectTitle() {
	try {
		return Services.prefs.getBoolPref(USE_ORIGINAL_TITLE_PREF, true);
	} catch (error) {
		warn("读取原标题设置失败，按开启处理：", error);
		return true;
	}
}

function getWindowFromSubject(subject) {
	try {
		if (subject?.document) return subject;
		if (subject?.defaultView?.document) return subject.defaultView;
	} catch (error) {
		warn("无法从文档观察通知取得 Window：", error);
	}
	return null;
}

function isEligibleDocument(doc) {
	try {
		if (!doc || doc.nodeType !== 9) return false;
		const win = doc.defaultView;
		if (!win || win !== win.top) return false;
		const protocol = win.location?.protocol || "";
		return protocol === "http:" || protocol === "https:";
	} catch (_) {
		return false;
	}
}

function protectTitle(doc) {
	if (!shouldProtectTitle()) return false;
	try {
		const title = doc.querySelector("head > title, title");
		if (!title) return false;

		let changed = false;
		if (!title.classList.contains("notranslate")) {
			title.classList.add("notranslate");
			changed = true;
		}
		if (title.getAttribute("translate") !== "no") {
			title.setAttribute("translate", "no");
			changed = true;
		}
		if (title.getAttribute(GUARD_ATTRIBUTE) !== "active") {
			title.setAttribute(GUARD_ATTRIBUTE, "active");
			changed = true;
		}

		if (changed) {
			log("已保护网页标题：", doc.documentURI || doc.URL || "");
		}
		return true;
	} catch (error) {
		warn("写入网页标题排除标记失败：", error);
		return false;
	}
}

function watchDocument(doc, source = "unknown") {
	if (!isEligibleDocument(doc)) return false;

	if (documentStates.has(doc)) {
		protectTitle(doc);
		return true;
	}

	const win = doc.defaultView;
	const MutationObserverClass = win?.MutationObserver;
	if (!MutationObserverClass) {
		warn("当前网页没有可用的 MutationObserver：", doc.documentURI || "");
		return false;
	}

	const state = {
		root: null,
		head: null,
		documentObserver: null,
		rootObserver: null,
		headObserver: null,
	};
	documentStates.set(doc, state);

	const attachHeadObserver = () => {
		const head = doc.head;
		if (!head) return;

		if (state.head !== head) {
			state.headObserver?.disconnect();
			state.head = head;
			state.headObserver = new MutationObserverClass(() => protectTitle(doc));
			state.headObserver.observe(head, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["class", "translate"],
			});
		}
		protectTitle(doc);
	};

	const attachRootObserver = () => {
		const root = doc.documentElement;
		if (!root) return;

		if (state.root !== root) {
			state.rootObserver?.disconnect();
			state.root = root;
			state.rootObserver = new MutationObserverClass(attachHeadObserver);
			state.rootObserver.observe(root, { childList: true });
		}
		attachHeadObserver();
	};

	// First wait only for the documentElement. Once available, watch its direct
	// children for <head>, then limit the deep observer to <head> itself.
	state.documentObserver = new MutationObserverClass(() => {
		if (doc.documentElement) {
			state.documentObserver?.disconnect();
			attachRootObserver();
		}
	});
	state.documentObserver.observe(doc, { childList: true });
	attachRootObserver();

	log("已为网页安装标题监视器：", {
		source,
		url: doc.documentURI || doc.URL || "",
		readyState: doc.readyState,
		hasHead: !!doc.head,
		hasTitle: !!doc.querySelector("title"),
	});
	return true;
}

export class ZenDIYTitleGuardV028Child extends JSWindowActorChild {
	constructor() {
		super();
		log("WindowActor Child 已实例化。");
		this._prefObserver = null;
	}

	actorCreated() {
		try {
			const doc = this.document;
			log("WindowActor 已创建：", doc?.documentURI || "");
			if (doc) watchDocument(doc, "actorCreated");

			this._prefObserver = {
				observe: () => {
					const currentDoc = this.document;
					if (currentDoc) {
						if (shouldProtectTitle()) watchDocument(currentDoc, "preference-change");
						else log("原标题保护已关闭；重新加载网页后生效。");
					}
				},
			};
			Services.prefs.addObserver(USE_ORIGINAL_TITLE_PREF, this._prefObserver);
		} catch (error) {
			warn("actorCreated 初始化失败：", error);
		}
	}

	observe(subject, topic, data) {
		try {
			const win = getWindowFromSubject(subject);
			const doc = win?.document;
			log("收到 Window 观察通知：", {
				topic,
				url: doc?.documentURI || "",
				hasDocument: !!doc,
			});
			if (doc) watchDocument(doc, topic);
		} catch (error) {
			warn("处理 Window 观察通知失败：", error);
		}
	}

	handleEvent(event) {
		if (event?.type !== "DOMContentLoaded" && event?.type !== "pageshow") return;
		try {
			const doc = this.document || event.target?.ownerDocument || event.target;
			if (doc?.nodeType === 9) watchDocument(doc, event.type);
		} catch (error) {
			warn("处理网页事件失败：", error);
		}
	}

	didDestroy() {
		try {
			if (this._prefObserver) {
				Services.prefs.removeObserver(USE_ORIGINAL_TITLE_PREF, this._prefObserver);
				this._prefObserver = null;
			}
		} catch (_) {}
	}
}
