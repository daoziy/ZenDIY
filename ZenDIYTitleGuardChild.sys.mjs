/*
 * ZenDIY 0.2.5 - TWP title guard for Gecko content processes.
 *
 * A JSProcessActor is used instead of a JSWindowActor because the
 * "document-element-inserted" notification has a Document subject. Gecko's
 * JSWindowActor observer registration only accepts notifications whose
 * subject identifies a window; JSProcessActorChild observers are invoked for
 * content-process notifications regardless of the subject type.
 */

const TITLE_SELECTOR = "head > title, title";
const USE_ORIGINAL_TITLE_PREF = "mod.zendiy.bookmark_use_original_title";

const Services = ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs").Services;

function shouldProtectTitle() {
	try {
		return Services.prefs.getBoolPref(USE_ORIGINAL_TITLE_PREF, true);
	} catch (_) {
		return true;
	}
}
const GUARD_ATTRIBUTE = "data-zendiy-title-guard";
const documentStates = new WeakMap();

function isTopLevelHTTPDocument(doc) {
	try {
		if (!doc || doc.nodeType !== 9) return false;
		const view = doc.defaultView;
		if (!view || view !== view.top) return false;
		return /^https?:$/.test(view.location.protocol || "");
	} catch (_) {
		return false;
	}
}

function protectTitle(doc) {
	if (!shouldProtectTitle()) return false;
	try {
		const title = doc.querySelector(TITLE_SELECTOR);
		if (!title) return false;
		if (!title.classList.contains("notranslate")) {
			title.classList.add("notranslate");
		}
		if (title.getAttribute("translate") !== "no") {
			title.setAttribute("translate", "no");
		}
		if (title.getAttribute(GUARD_ATTRIBUTE) !== "active") {
			title.setAttribute(GUARD_ATTRIBUTE, "active");
			console.info("[ZenDIY][TitleGuard] 已保护网页标题：", doc.location?.href || "");
		}
		return true;
	} catch (_) {
		return false;
	}
}

function watchDocument(doc) {
	if (!isTopLevelHTTPDocument(doc) || documentStates.has(doc)) return;

	const view = doc.defaultView;
	const MutationObserverClass = view?.MutationObserver;
	if (!MutationObserverClass) return;

	const state = {
		doc,
		head: null,
		rootObserver: null,
		headObserver: null,
	};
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
			state.headObserver.observe(head, { childList: true });
		}
		protectTitle(doc);
	};

	// document-element-inserted fires when <html> is created, often before
	// <head> and <title> have been parsed. Watch only the direct children of
	// <html> to detect a newly created/replaced <head>, then watch that head
	// for title insertion/replacement. This avoids a whole-document observer.
	const root = doc.documentElement;
	if (root) {
		state.rootObserver = new MutationObserverClass(attachHeadObserver);
		state.rootObserver.observe(root, { childList: true });
	}
	attachHeadObserver();
}

export class ZenDIYTitleGuardChild extends JSProcessActorChild {
	observe(subject, topic) {
		if (topic !== "document-element-inserted") return;
		// For this topic Gecko supplies the Document itself as the subject.
		// The process actor runs in the same content process as that DOM, so
		// these mutations are local and do not cross the Fission process boundary.
		watchDocument(subject);
	}
}
