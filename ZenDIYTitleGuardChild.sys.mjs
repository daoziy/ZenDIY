/*
 * ZenDIY 0.2.7 - TWP title guard for Gecko content processes.
 *
 * 0.2.5 listened only to "document-element-inserted". Gecko's initial HTML
 * parser notification for a newly created Document root is
 * "initial-document-element-inserted". We now subscribe to both topics and
 * log each stage so a failed actor can be diagnosed without guessing.
 */

const LOG_PREFIX = "[ZenDIY][TitleGuard]";
const USE_ORIGINAL_TITLE_PREF = "mod.zendiy.bookmark_use_original_title";
const GUARD_ATTRIBUTE = "data-zendiy-title-guard";
const documentStates = new WeakMap();
const OBSERVED_TOPICS = new Set([
	"initial-document-element-inserted",
	"document-element-inserted",
]);

const Services = ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs").Services;

function log(...args) {
	console.info(LOG_PREFIX, ...args);
}

function warn(...args) {
	console.warn(LOG_PREFIX, ...args);
}

function shouldProtectTitle() {
	try {
		return Services.prefs.getBoolPref(USE_ORIGINAL_TITLE_PREF, true);
	} catch (error) {
		warn("读取原标题设置失败，按开启处理：", error);
		return true;
	}
}

function isTopLevelHTTPDocument(doc) {
	try {
		if (!doc || doc.nodeType !== 9) return false;
		const view = doc.defaultView;
		if (!view) return false;
		if (view !== view.top) return false;
		return /^https?:$/.test(view.location.protocol || "");
	} catch (error) {
		warn("判断网页文档类型失败：", error);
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
			log("已给网页 <title> 添加排除标记：", doc.documentURI || doc.URL || "");
		}
		return true;
	} catch (error) {
		warn("写入网页标题排除标记失败：", error);
		return false;
	}
}

function watchDocument(doc) {
	if (!isTopLevelHTTPDocument(doc)) {
		return;
	}
	if (documentStates.has(doc)) {
		protectTitle(doc);
		return;
	}

	const view = doc.defaultView;
	const MutationObserverClass = view?.MutationObserver;
	if (!MutationObserverClass) {
		warn("当前网页没有可用的 MutationObserver：", doc.documentURI || "");
		return;
	}

	const state = { head: null, rootObserver: null, headObserver: null };
	documentStates.set(doc, state);

	const attachHeadObserver = () => {
		const head = doc.head;
		if (!head) {
			protectTitle(doc);
			return;
		}
		if (state.head !== head) {
			state.headObserver?.disconnect();
			state.head = head;
			state.headObserver = new MutationObserverClass(() => protectTitle(doc));
			state.headObserver.observe(head, { childList: true, subtree: true });
		}
		protectTitle(doc);
	};

	const root = doc.documentElement;
	if (root) {
		state.rootObserver = new MutationObserverClass(attachHeadObserver);
		state.rootObserver.observe(root, { childList: true });
	}
	attachHeadObserver();
	log("已开始监视网页标题：", doc.documentURI || doc.URL || "");
}

export class ZenDIYTitleGuardV027Child extends JSProcessActorChild {
	constructor() {
		super();
		log("内容进程 Actor 已实例化。");
	}

	actorCreated() {
		log("内容进程 Actor 已完成初始化。");
	}

	observe(subject, topic, data) {
		if (!OBSERVED_TOPICS.has(topic)) return;
		log("收到文档观察通知：", {
			topic,
			nodeType: subject?.nodeType ?? null,
			url: subject?.documentURI || subject?.URL || "",
		});
		watchDocument(subject);
	}
}
