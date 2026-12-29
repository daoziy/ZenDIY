/*
 * ZenDIY 0.2.3
 * Target: Zen Browser 1.28b / Firefox 162.x
 *
 * Features are configurable through Sine's native mod preferences page.
 *  1. Open related tabs immediately after their source in folders, pinned tabs,
 *     and ordinary tabs.
 *  2. When the active tab is closed, select the visible tab immediately above
 *     it (falling back to the next visible tab at the top of the strip).
 *  3. Add the current page to a right-clicked bookmark folder with an always-on
 *     title editor and configurable top/bottom insertion position.
 *
 * This is privileged browser-chrome code. Zen internals may change between
 *     releases. Back up the profile before installing or updating this mod.
 */

(() => {
	"use strict";

	const MOD = "[ZenDIY]";
	const VERSION = "0.2.3";
	const PREF_CLOSE_MRU = "zen.tabs.select-recently-used-on-close";
	const PREFS = Object.freeze({
		closeLeft: "mod.zendiy.enable_left_tab_on_close",
		relatedTabs: "mod.zendiy.open_related_tabs_after_current",
		bookmarkMenu: "mod.zendiy.enable_bookmark_folder_action",
		bookmarkPosition: "mod.zendiy.bookmark_position",
	});
	const BOOKMARK_ITEM_ID = "zendiy-add-page-to-folder";
	const BOOKMARK_SEPARATOR_ID = "zendiy-bookmark-folder-separator";

	if (window.__zenDIYLoaded) return;
	if (!window.gBrowser || !window.Services) {
		console.warn(MOD, "未找到 gBrowser / Services，脚本未启动。");
		return;
	}
	window.__zenDIYLoaded = true;

	const log = (...args) => console.info(MOD, ...args);
	const warn = (...args) => console.warn(MOD, ...args);
	const error = (...args) => console.error(MOD, ...args);
	const tabContainer = gBrowser.tabContainer;

	// ---------- Preferences ----------

	function getBoolPref(name, fallback) {
		try {
			return Services.prefs.getBoolPref(name, fallback);
		} catch (_) {
			return fallback;
		}
	}

	function getStringPref(name, fallback) {
		try {
			return Services.prefs.getStringPref(name, fallback);
		} catch (_) {
			return fallback;
		}
	}

	function isEnabled(name) {
		return getBoolPref(name, true);
	}

	// Zen's MRU preference must be disabled while ZenDIY enforces left-tab
	// selection. When the feature is switched off, clear the user override so
	// Zen returns to its own packaged default.
	function syncNativeClosePreference() {
		try {
			if (isEnabled(PREFS.closeLeft)) {
				Services.prefs.setBoolPref(PREF_CLOSE_MRU, false);
			} else if (Services.prefs.prefHasUserValue(PREF_CLOSE_MRU)) {
				Services.prefs.clearUserPref(PREF_CLOSE_MRU);
			}
		} catch (err) {
			warn("同步 Zen 原生关闭标签设置失败：", err);
		}
	}

	const closePreferenceObserver = {
		observe() {
			syncNativeClosePreference();
			if (!isEnabled(PREFS.closeLeft)) cancelPendingCloseFocus("关闭后返回上方标签功能已关闭");
		},
	};
	try {
		syncNativeClosePreference();
		Services.prefs.addObserver(PREFS.closeLeft, closePreferenceObserver);
	} catch (err) {
		warn("注册关闭标签设置监听失败：", err);
	}

	// ---------- Shared browser helpers ----------

	function isUsableTab(tab, closingTab = null) {
		if (!tab || tab === closingTab || !tab.isConnected) return false;
		if (tab.closing || tab.hasAttribute?.("closing")) return false;
		if (tab.hidden) return false;
		if (typeof tab.visible === "boolean" && !tab.visible) return false;
		if (gBrowser._removingTabs?.has?.(tab)) return false;
		return true;
	}

	function getPreviousVisibleTab(closingTab) {
		const tabs = Array.from(gBrowser.tabs || []);
		const index = tabs.indexOf(closingTab);
		if (index < 0) return null;

		// Zen uses a vertical tab strip; DOM tab order is also the visual order.
		for (let i = index - 1; i >= 0; i--) {
			if (isUsableTab(tabs[i], closingTab)) return tabs[i];
		}
		for (let i = index + 1; i < tabs.length; i++) {
			if (isUsableTab(tabs[i], closingTab)) return tabs[i];
		}
		return null;
	}

	const closeJobsScheduled = new WeakSet();
	let pendingCloseFocus = null;
	let nativeRemoveDepth = 0;
	let applyingCloseFocus = false;

	function cancelPendingCloseFocus(reason = "用户切换标签") {
		if (!pendingCloseFocus) return;
		for (const timer of pendingCloseFocus.timers) window.clearTimeout(timer);
		pendingCloseFocus = null;
		log(`已取消延迟的关闭后标签选择：${reason}。`);
	}

	function scheduleFocusAfterClose(closingTab, targetTab, source = "unknown") {
		if (!isEnabled(PREFS.closeLeft)) return;
		if (!closingTab || !targetTab || closeJobsScheduled.has(closingTab)) return;
		closeJobsScheduled.add(closingTab);
		cancelPendingCloseFocus("发生了新的标签关闭");

		// The native close handler normally chooses a tab synchronously. These
		// short retries handle Zen's delayed selection/animation without
		// overriding a later deliberate tab switch by the user.
		const job = { closingTab, targetTab, timers: [] };
		pendingCloseFocus = job;
		for (const delay of [0, 80, 220]) {
			const timer = window.setTimeout(() => {
				if (pendingCloseFocus !== job) return;
				try {
					if (window.closed || !isUsableTab(targetTab, closingTab) ||
						!Array.from(gBrowser.tabs || []).includes(targetTab)) {
						cancelPendingCloseFocus("目标标签已不存在");
						return;
					}
					if (gBrowser.selectedTab !== targetTab) {
						applyingCloseFocus = true;
						try {
							gBrowser.selectedTab = targetTab;
						} finally {
							applyingCloseFocus = false;
						}
						log(`关闭标签后已切换到上方标签（${source}）。`);
					}
				} catch (err) {
					warn("关闭标签后切换到上方标签失败：", err);
				}
				if (delay === 220 && pendingCloseFocus === job) pendingCloseFocus = null;
			}, delay);
			job.timers.push(timer);
		}
	}

	function onTabSelectDuringClose(event) {
		if (!pendingCloseFocus || nativeRemoveDepth > 0 || applyingCloseFocus) return;
		if (event.target !== pendingCloseFocus.targetTab) {
			cancelPendingCloseFocus("检测到用户或浏览器切换到了其他标签");
		}
	}

	function patchRemoveTab() {
		const originalRemoveTab = gBrowser.removeTab;
		if (typeof originalRemoveTab !== "function" || originalRemoveTab.__zwkWrapped) {
			warn("无法包装 gBrowser.removeTab；将仅使用 TabClose 事件作为备用。");
			return false;
		}

		const wrappedRemoveTab = function (tab, ...args) {
			const closingTab = tab || this.selectedTab;
			const shouldHandleClose = isEnabled(PREFS.closeLeft);
			const wasSelected = shouldHandleClose && closingTab === this.selectedTab;
			const targetTab = wasSelected ? getPreviousVisibleTab(closingTab) : null;
			let result;
			nativeRemoveDepth++;
			try {
				result = originalRemoveTab.call(this, tab, ...args);
			} finally {
				nativeRemoveDepth--;
			}
			if (targetTab) scheduleFocusAfterClose(closingTab, targetTab, "removeTab");
			return result;
		};
		wrappedRemoveTab.__zwkWrapped = true;
		wrappedRemoveTab.__zwkOriginal = originalRemoveTab;

		try {
			gBrowser.removeTab = wrappedRemoveTab;
			if (gBrowser.removeTab !== wrappedRemoveTab) throw new Error("removeTab 不允许覆写");
			log("已接管 gBrowser.removeTab，在关闭前记录上方标签。");
			return true;
		} catch (err) {
			warn("接管 gBrowser.removeTab 失败：", err);
			return false;
		}
	}

	function onTabClose(event) {
		if (!isEnabled(PREFS.closeLeft)) return;
		const closingTab = event.target;
		if (!closingTab || event.detail?.adoptedBy || event.detail?.inMultiselection) return;

		// Fallback for close paths that do not call the wrapped removeTab method.
		const wasSelected = closingTab === gBrowser.selectedTab ||
			closingTab.hasAttribute?.("selected") || closingTab.hasAttribute?.("visuallyselected");
		if (!wasSelected) return;

		const targetTab = getPreviousVisibleTab(closingTab);
		if (targetTab) scheduleFocusAfterClose(closingTab, targetTab, "TabClose fallback");
	}

	patchRemoveTab();
	tabContainer.addEventListener("TabClose", onTabClose, true);
	tabContainer.addEventListener("TabSelect", onTabSelectDuringClose, true);

	// ---------- Open every related tab immediately after its source ----------

	function isZenFolder(group) {
		return !!group && (group.isZenFolder === true || group.localName === "zen-folder");
	}

	function isPinnedTab(tab) {
		return !!(tab && (tab.pinned === true || tab.hasAttribute?.("pinned")));
	}

	function getOpenerTab(tab, selectedAtOpen) {
		return tab?.owner || tab?.ownerTab || tab?.openerTab ||
			tab?.linkedBrowser?.openerTab || selectedAtOpen || null;
	}

	function moveTabImmediatelyAfter(tab, owner) {
		if (!tab?.isConnected || !owner?.isConnected || tab === owner) return false;
		if (typeof gBrowser.moveTabAfter === "function") {
			gBrowser.moveTabAfter(tab, owner);
			return true;
		}
		const tabs = Array.from(gBrowser.tabs || []);
		const ownerIndex = tabs.indexOf(owner);
		if (ownerIndex < 0 || typeof gBrowser.moveTabTo !== "function") return false;
		gBrowser.moveTabTo(tab, ownerIndex + 1);
		return true;
	}

	function placeRelatedTabAfterSource(tab, selectedAtOpen) {
		if (!isEnabled(PREFS.relatedTabs)) return;
		if (!tab || !tab.isConnected || tab === selectedAtOpen) return;

		const owner = getOpenerTab(tab, selectedAtOpen);
		if (!owner || !owner.isConnected) return;

		const folder = owner.group;
		if (isZenFolder(folder)) {
			try {
				if (tab.group !== folder) {
					if (typeof folder.addTabs !== "function") {
						warn("来源标签属于文件夹，但当前文件夹没有 addTabs() 接口。");
						return;
					}
					folder.addTabs([tab]);
				}
				const move = () => {
					if (tab.isConnected && owner.isConnected) moveTabImmediatelyAfter(tab, owner);
				};
				move();
				window.setTimeout(move, 80);
				log("已将新标签加入来源文件夹，并放到来源标签右侧。");
			} catch (err) {
				warn("整理文件夹新标签失败：", err);
			}
			return;
		}

		// Firefox keeps pinned tabs in a separate contiguous region. Pin a
		// related tab first when its source is pinned, then move it next to source.
		try {
			if (isPinnedTab(owner) && !isPinnedTab(tab)) {
				gBrowser.pinTab(tab);
			} else if (!isPinnedTab(owner) && isPinnedTab(tab) &&
				typeof gBrowser.unpinTab === "function") {
				gBrowser.unpinTab(tab);
			}

			const move = () => {
				if (!tab.isConnected || !owner.isConnected) return;
				if (isPinnedTab(tab) !== isPinnedTab(owner)) return;
				if (!moveTabImmediatelyAfter(tab, owner)) warn("无法将新标签移动到来源标签右侧。");
			};
			move();
			window.setTimeout(move, 80);
			log(isPinnedTab(owner)
				? "已将新标签加入置顶区，并放到来源标签右侧。"
				: "已将新标签放到来源标签右侧。");
		} catch (err) {
			warn("调整关联新标签位置失败：", err);
		}
	}

	function onTabOpen(event) {
		const tab = event.target;
		const selectedAtOpen = gBrowser.selectedTab;
		window.setTimeout(() => placeRelatedTabAfterSource(tab, selectedAtOpen), 0);
	}

	tabContainer.addEventListener("TabOpen", onTabOpen, true);

	// ---------- Keep TWP from translating the document title ----------

	// TWP (Translate Web Pages) supports both `notranslate` and
	// `translate="no"` on the <title> element. Its own pageTranslator checks
	// these markers before assigning a translated value to document.title.
	// Protecting the title before TWP starts translation is more reliable than
	// trying to recover the original value after another extension has changed it.
	const originalPageTitles = new WeakMap();
	const pageTitleLocations = new WeakMap();
	const titleProtectionObservers = new WeakMap();
	const titleProtectionObserverURLs = new WeakMap();

	function currentBrowserURL(browser, doc = null) {
		return doc?.documentURI || doc?.location?.href || browser?.currentURI?.spec || "";
	}

	function findBrowserForDocument(doc) {
		try {
			const direct = gBrowser.getBrowserForDocument?.(doc);
			if (direct) return direct;
		} catch (_) {}
		try {
			const embedder = doc?.defaultView?.browsingContext?.top?.embedderElement;
			if (embedder?.localName === "browser") return embedder;
		} catch (_) {}
		for (const browser of gBrowser.browsers || []) {
			try {
				if (browser.contentDocument === doc) return browser;
			} catch (_) {}
		}
		return null;
	}

	function normalizePageTitle(title) {
		return String(title || "").replace(/\s+/g, " ").trim();
	}

	function cacheInitialPageTitle(browser, title, url, source) {
		const value = normalizePageTitle(title);
		if (!browser || !value || value.length > 2048) return false;
		if (/^(?:about:blank|about:newtab)$/i.test(value)) return false;
		const currentURL = url || currentBrowserURL(browser);
		const previous = originalPageTitles.get(browser);
		if (previous?.title && (!previous.url || !currentURL || previous.url === currentURL)) return false;
		originalPageTitles.set(browser, { title: value, url: currentURL, source });
		log(`已保留网页原始标题（${source}）。`, value);
		return true;
	}

	function getTitleElement(doc) {
		try {
			return doc?.querySelector?.("head > title") || doc?.querySelector?.("title") || null;
		} catch (_) {
			return null;
		}
	}

	function protectTitleElement(titleElement, browser, url, source = "title element") {
		if (!titleElement) return false;
		try {
			// TWP's upstream implementation explicitly checks either marker.
			if (!titleElement.classList.contains("notranslate")) {
				titleElement.classList.add("notranslate");
			}
			if (titleElement.getAttribute("translate") !== "no") {
				titleElement.setAttribute("translate", "no");
			}
			const value = normalizePageTitle(titleElement.textContent);
			if (value && !originalPageTitles.has(browser)) {
				cacheInitialPageTitle(browser, value, url, source);
			}
			return true;
		} catch (err) {
			warn("保护网页标题不被 TWP 翻译失败：", err);
			return false;
		}
	}

	function titleFromMutationRecords(records, doc) {
		// If a translator changes the existing title text node, oldValue is the
		// source-language title that existed immediately before the mutation.
		for (const record of records) {
			if (record.type === "characterData" && record.oldValue?.trim()) {
				const parent = record.target?.parentElement;
				if (parent?.closest?.("title")) return normalizePageTitle(record.oldValue);
			}
		}
		// If a title element is replaced, the removed node still contains its
		// original text and is more trustworthy than the newly inserted node.
		for (const record of records) {
			if (record.type !== "childList") continue;
			for (const removed of record.removedNodes || []) {
				const titleNode = removed.nodeType === 1
					? (removed.localName === "title" ? removed : removed.querySelector?.("title"))
					: (record.target?.localName === "title" ? record.target : null);
				const value = normalizePageTitle(titleNode?.textContent);
				if (value) return value;
			}
		}
		// For normal parser insertion, the newly created title text is original.
		for (const record of records) {
			if (record.type !== "childList") continue;
			for (const added of record.addedNodes || []) {
				const titleNode = added.nodeType === 1
					? (added.localName === "title" ? added : added.querySelector?.("title"))
					: (record.target?.localName === "title" ? record.target : null);
				const value = normalizePageTitle(titleNode?.textContent);
				if (value) return value;
			}
		}
		return "";
	}

	function observeAndProtectPageTitle(doc, captureCurrentTitle = true) {
		try {
			const view = doc?.defaultView;
			if (!view || view !== view.top || !doc.documentElement) return;
			const browser = findBrowserForDocument(doc);
			if (!browser) return;
			const url = currentBrowserURL(browser, doc);
			if (!/^https?:/i.test(url)) return;
			const MutationObserverClass = view.MutationObserver || window.MutationObserver;
			if (!MutationObserverClass) return;

			// Protect a title that already exists. At document-element-inserted
			// this is normally before TWP's document-end translation routine.
			const existingTitle = getTitleElement(doc);
			if (existingTitle) {
				if (captureCurrentTitle) {
					protectTitleElement(existingTitle, browser, url, "文档初始标题");
				} else {
					// Existing tabs may already have been translated before ZenDIY was
					// loaded. Mark them for future translations, but do not mistake the
					// current translated title for the original one.
					try {
						existingTitle.classList.add("notranslate");
						existingTitle.setAttribute("translate", "no");
					} catch (_) {}
				}
			}

			const oldObserver = titleProtectionObservers.get(browser);
			oldObserver?.disconnect?.();
			const observer = new MutationObserverClass(records => {
				const originalFromMutation = titleFromMutationRecords(records, doc);
				if (originalFromMutation) {
					cacheInitialPageTitle(browser, originalFromMutation, url, "标题变化前的原始文本");
				}

				const currentTitle = getTitleElement(doc);
				if (!currentTitle) return;
				// New/replaced title elements must also be protected, including SPA
				// pages that replace their <title> node after initial navigation.
				const wasProtected = currentTitle.classList.contains("notranslate") &&
					currentTitle.getAttribute("translate") === "no";
				protectTitleElement(currentTitle, browser, url, "新建或更新的 title 元素");
				if (wasProtected && originalFromMutation) return;
			});

			observer.observe(doc.documentElement, {
				subtree: true,
				childList: true,
				characterData: true,
				characterDataOldValue: true,
			});
			titleProtectionObservers.set(browser, observer);
			titleProtectionObserverURLs.set(browser, url);
		} catch (err) {
			warn("安装 TWP 标题保护观察器失败：", err);
		}
	}

	const documentElementObserver = {
		observe(subject, topic) {
			if (topic === "document-element-inserted") observeAndProtectPageTitle(subject, true);
		},
	};
	try {
		Services.obs.addObserver(documentElementObserver, "document-element-inserted");
	} catch (err) {
		warn("注册网页标题保护观察器失败：", err);
	}

	const pageTitleProgressListener = {
		onLocationChange(browser, webProgress, request, location, flags) {
			if (!browser || (webProgress && !webProgress.isTopLevel)) return;
			try {
				const sameDocumentFlag = Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT;
				if (typeof sameDocumentFlag === "number" && (flags & sameDocumentFlag)) return;
			} catch (_) {}
			const nextURL = location?.spec || browser?.currentURI?.spec || "";
			const observerURL = titleProtectionObserverURLs.get(browser);
			if (observerURL && nextURL && observerURL !== nextURL) {
				titleProtectionObservers.get(browser)?.disconnect?.();
				titleProtectionObservers.delete(browser);
				titleProtectionObserverURLs.delete(browser);
			}
			const cached = originalPageTitles.get(browser);
			if (!cached?.url || !nextURL || cached.url !== nextURL) originalPageTitles.delete(browser);
			pageTitleLocations.set(browser, nextURL);
		},
	};

	try {
		gBrowser.addTabsProgressListener(pageTitleProgressListener);
		// Existing documents may already have been translated. Protect their
		// title from the next TWP run, but require a reload to restore original
		// text when a previous translation has already replaced it.
		for (const browser of gBrowser.browsers || []) {
			if (browser.contentDocument) observeAndProtectPageTitle(browser.contentDocument, false);
		}
	} catch (err) {
		warn("无法注册 TWP 网页标题保护：", err);
	}

	// ---------- Bookmark folder context-menu command ----------

	function importSymbol(uri, symbol) {
		try {
			const namespace = ChromeUtils.importESModule(uri);
			return namespace?.[symbol] || null;
		} catch (err) {
			warn(`导入 ${symbol} 失败（${uri}）：`, err);
			return null;
		}
	}

	// Keep imports independent: a failure in PlacesUIUtils must not invalidate
	// the actual bookmark database service.
	const PlacesUtils = importSymbol("resource://gre/modules/PlacesUtils.sys.mjs", "PlacesUtils");
	const PlacesTransactions = importSymbol("resource://gre/modules/PlacesTransactions.sys.mjs", "PlacesTransactions");
	const PlacesUIUtils = importSymbol("resource:///modules/PlacesUIUtils.sys.mjs", "PlacesUIUtils") ||
		window.PlacesUIUtils || null;

	function getPlacesNodeFromTrigger(trigger, popup) {
		if (!trigger) return popup?._view?.selectedNode || null;

		// A Places toolbar/menu item can carry the result node directly.
		for (let element = trigger; element; element = element.parentNode) {
			if (element._placesNode) return element._placesNode;
			if (element.node && typeof element.node === "object" &&
				("bookmarkGuid" in element.node || "itemId" in element.node)) {
				return element.node;
			}
		}

		try {
			const view = popup?._view || PlacesUIUtils?.getViewForNode?.(trigger);
			if (view?.selectedNode) return view.selectedNode;
			if (Array.isArray(view?.selectedNodes) && view.selectedNodes.length) {
				return view.selectedNodes[0];
			}
		} catch (err) {
			warn("读取书签视图选中节点失败：", err);
		}
		return null;
	}

	function getFolderGuid(node) {
		if (!node || !PlacesUtils) return null;

		let isFolder = false;
		try {
			isFolder = !!(
				PlacesUtils.nodeIsFolderOrShortcut?.(node) ||
				PlacesUtils.nodeIsFolder?.(node)
			);
		} catch (err) {
			warn("判断书签节点类型失败：", err);
		}

		// Compatibility fallback for result-node implementations exposing the
		// folder type but not the helper predicates.
		if (!isFolder) {
			try {
				const resultTypes = Ci.nsINavHistoryResultNode;
				isFolder = node.type === resultTypes.RESULT_TYPE_FOLDER ||
					node.type === resultTypes.RESULT_TYPE_FOLDER_SHORTCUT;
			} catch (_) {}
		}
		if (!isFolder) return null;

		try {
			const guid = PlacesUtils.getConcreteItemGuid?.(node) ||
				node.bookmarkGuid || node.guid || null;
			if (guid === PlacesUtils.bookmarks.rootGuid) return null;
			return guid;
		} catch (err) {
			warn("解析书签文件夹 GUID 失败：", err);
			return null;
		}
	}

	const BOOKMARK_ICON_DATA_URI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAC8klEQVR42l2TT2gcZRjGf+8338zOZLPbNFlsiNQGDI2KNBqFbPDYgr2IUggoetdivYtaltz1pFYogheLkBwEpf9QEbyI6MU/BzVqKrGpNWmTzXZmdmfm+14PaxR8Ls/pgYeH5ycAdNSwLB7g+MvdiTBNDf/XnaFdeW9qG9BOR83ysnjZD598JW0njfisz/w83htRj/GKODCqaOkASML4h0HWe2Pl3MSlTkeNADx+Nlu0YXS1GAQNl1cYBXEeC4hXxHlGYwjwWAnRSvAuPXXh7YMfytLSSpDd/9SVJA5PPHy4KOJIQ1dCI4bQeASlGMCnXxTkqcPi3Vhz1Pqy/+PN375+1AYzh1u9np87OY+eeTIKK49YAx9cvM3Hn+9ijLBwrM5rL46zdcux8UcVXL6aahLJ9MFD0zM23+1GxnppNRBA+wMYieHaZsnvmxWBFVrjJS89ZwEL1AgFuXypr804sOb6Zk49hoUHhivXa2AEkshgDAgwEhu8BzfckaVTdcYayI0bJRYgQCk9DBz0CziQwF7muGs8ZCQx7PUqMNDLFWuVXgpGIfynE6ZSSgd5BXkBNlDmjsacaDdIasIvGwXdTIlEiETY9YB6KMFCH1QRHdYNDJQeHnmwzrur29zJHC883SKyyidb35NKzmPhHIETSkosxATqsRacB++hKIUwDjj97CFUlNgIX+6ssZbeZDJpcjH9hsnmnH61nWGnJuqu6Hv5a8vr0SlDWgMREBm+2QGjwHgUcQ9jtGp1IpNza1Cauni1kwvrW9vfLv78/qou/rqWlkFgQryqqAKKeECVOGixM71D90DXyWf3mY2N7M/Z2fV1AXjm9NYTYpofDbISV+QYr0MO9l09UsHdYzVGoojbuwFOtp9/Z/XI+aDTUfPW6/Wfjs2f+W40SWbjQBtxJFVipYprUsWhVEloqqQmZT6oimzg143Ze/XcypHz/8K0T2S7vZLMPHT83nBQBZTFfygXEJtQocQG16+9eaG9Byog+jfmN14MqUom5gAAAABJRU5ErkJggg==";

	function getBookmarkIconDataURI() {
		return BOOKMARK_ICON_DATA_URI;
	}

	function ensureBookmarkContextItem() {
		const popup = document.getElementById("placesContext");
		if (!popup || popup.dataset.zenDIYBound === "true") return;
		popup.dataset.zenDIYBound = "true";

		const separator = document.createXULElement("menuseparator");
		separator.id = BOOKMARK_SEPARATOR_ID;
		separator.hidden = true;

		const item = document.createXULElement("menuitem");
		item.id = BOOKMARK_ITEM_ID;
		item.setAttribute("label", "添加网页到文件夹");
		item.setAttribute("class", "menuitem-iconic");
		item.setAttribute("tooltiptext", "将当前网页添加到所选书签文件夹");
		// XUL menuitems reliably consume the image attribute. Keep the CSS
		// fallback as well for themes that render icons through list-style-image.
		item.setAttribute("image", getBookmarkIconDataURI());
		item.setAttribute("style", `list-style-image: url(\"${getBookmarkIconDataURI()}\") !important;`);
		item.hidden = true;
		item.addEventListener("command", () => addCurrentTabToFolder(item.dataset.folderGuid, item));

		popup.appendChild(separator);
		popup.appendChild(item);

		// Bubble phase lets Firefox's own Places context-menu handler populate
		// popup._view before we inspect the selected result node.
		popup.addEventListener("popupshowing", () => {
			if (!isEnabled(PREFS.bookmarkMenu)) {
				separator.hidden = true;
				item.hidden = true;
				item.disabled = true;
				delete item.dataset.folderGuid;
				return;
			}
			const triggers = [
				popup.triggerNode,
				PlacesUIUtils?.lastContextMenuTriggerNode,
				document.popupNode,
			].filter((node, index, all) => node && all.indexOf(node) === index);

			let folderGuid = null;
			for (const trigger of triggers) {
				const node = getPlacesNodeFromTrigger(trigger, popup);
				folderGuid = getFolderGuid(node);
				if (folderGuid) break;
			}
			if (!folderGuid) {
				folderGuid = getFolderGuid(popup._view?.selectedNode || null);
			}
			const show = !!folderGuid;

			separator.hidden = !show;
			item.hidden = !show;
			item.disabled = !show;
			if (show) {
				item.dataset.folderGuid = folderGuid;
			} else {
				delete item.dataset.folderGuid;
			}
		}, false);

		log("已添加书签文件夹右键命令。", {
			placesUtils: !!PlacesUtils,
			placesTransactions: !!PlacesTransactions,
			placesUIUtils: !!PlacesUIUtils,
		});
	}

	function getBookmarkInsertionIndex() {
		const position = getStringPref(PREFS.bookmarkPosition, "end");
		if (position === "start") return 0;
		return PlacesUtils?.bookmarks?.DEFAULT_INDEX ?? -1;
	}

	function createBookmarkTitleEditor(draft, menuItem) {
		const createHTML = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
		const oldEditor = document.getElementById("zendiy-bookmark-title-editor");
		oldEditor?.remove();

		const overlay = createHTML("div");
		overlay.id = "zendiy-bookmark-title-editor";
		overlay.setAttribute("role", "presentation");
		overlay.style.cssText = [
			"position:fixed", "inset:0", "z-index:2147483647", "display:flex",
			"align-items:center", "justify-content:center", "padding:24px",
			"background:rgba(10,15,28,.34)", "backdrop-filter:blur(4px)",
		].join(";");

		const dialog = createHTML("section");
		dialog.setAttribute("role", "dialog");
		dialog.setAttribute("aria-modal", "true");
		dialog.setAttribute("aria-labelledby", "zendiy-bookmark-title-heading");
		dialog.style.cssText = [
			"box-sizing:border-box", "width:min(420px,100%)", "padding:22px 22px 18px",
			"border:1px solid var(--arrowpanel-border-color,rgba(0,0,0,.12))",
			"border-radius:16px", "background:var(--arrowpanel-background,#fff)",
			"color:var(--arrowpanel-color,#202124)",
			"box-shadow:0 22px 70px rgba(0,0,0,.28)",
			"font:menu", "display:flex", "flex-direction:column", "gap:12px",
		].join(";");

		const heading = createHTML("div");
		heading.id = "zendiy-bookmark-title-heading";
		heading.textContent = "添加网页到文件夹";
		heading.style.cssText = "font-size:16px;font-weight:650;letter-spacing:.1px;";

		const destination = createHTML("div");
		destination.textContent = `目标文件夹：${draft.folderTitle || "书签文件夹"}`;
		destination.style.cssText = "font-size:12px;opacity:.72;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

		const fieldLabel = createHTML("label");
		fieldLabel.textContent = "网页标题";
		fieldLabel.setAttribute("for", "zendiy-bookmark-title-input");
		fieldLabel.style.cssText = "font-size:12px;font-weight:600;margin-top:2px;";

		const input = createHTML("input");
		input.id = "zendiy-bookmark-title-input";
		input.type = "text";
		input.value = draft.title;
		input.autocomplete = "off";
		input.spellcheck = false;
		input.style.cssText = [
			"box-sizing:border-box", "width:100%", "height:38px", "padding:0 11px",
			"border:1px solid var(--input-border-color,rgba(127,127,127,.36))",
			"border-radius:9px", "background:var(--input-bgcolor,Field)",
			"color:var(--input-color,FieldText)", "font:inherit", "font-size:13px",
			"outline-offset:2px",
		].join(";");

		const status = createHTML("div");
		status.setAttribute("aria-live", "polite");
		status.style.cssText = "min-height:16px;font-size:11px;color:var(--warning-color,#b45309);";

		const footer = createHTML("div");
		footer.style.cssText = "display:flex;justify-content:flex-end;gap:8px;margin-top:2px;";

		const makeButton = (label, primary = false) => {
			const button = createHTML("button");
			button.type = "button";
			button.textContent = label;
			button.style.cssText = [
				"min-width:76px", "height:34px", "padding:0 13px", "border-radius:9px",
				"border:1px solid " + (primary ? "transparent" : "var(--button-border-color,rgba(127,127,127,.28))"),
				"background:" + (primary ? "var(--button-primary-bgcolor,#2563eb)" : "var(--button-bgcolor,rgba(127,127,127,.10))"),
				"color:" + (primary ? "var(--button-primary-color,#fff)" : "var(--button-color,inherit)"),
				"font:inherit", "font-size:12px", "font-weight:600", "cursor:pointer",
			].join(";");
			return button;
		};

		const cancelButton = makeButton("取消");
		const saveButton = makeButton("添加书签", true);
		footer.append(cancelButton, saveButton);
		dialog.append(heading, destination, fieldLabel, input, status, footer);
		overlay.appendChild(dialog);
		document.documentElement.appendChild(overlay);

		let finished = false;
		const closeEditor = () => {
			if (finished) return;
			finished = true;
			overlay.remove();
		};
		const submit = async () => {
			if (finished) return;
			const title = input.value.trim() || draft.uri.spec;
			saveButton.disabled = true;
			cancelButton.disabled = true;
			input.disabled = true;
			saveButton.textContent = "正在添加…";
			try {
				await saveBookmarkToFolder({ ...draft, title }, menuItem);
				closeEditor();
			} catch (err) {
				status.textContent = `添加失败：${err.message || err}`;
				saveButton.disabled = false;
				cancelButton.disabled = false;
				input.disabled = false;
				saveButton.textContent = "重试";
				input.focus();
			}
		};

		cancelButton.addEventListener("click", closeEditor);
		saveButton.addEventListener("click", submit);
		overlay.addEventListener("mousedown", event => {
			if (event.target === overlay) closeEditor();
		});
		overlay.addEventListener("keydown", event => {
			if (event.key === "Escape") {
				event.preventDefault();
				closeEditor();
			} else if (event.key === "Enter" && event.target === input) {
				event.preventDefault();
				submit();
			}
		});

		window.requestAnimationFrame(() => {
			input.focus();
			input.select();
		});
	}

	async function saveBookmarkToFolder(draft, menuItem) {
		if (!PlacesUtils?.bookmarks?.insert) {
			throw new Error("Places 书签数据库服务未成功加载。请检查控制台中的 PlacesUtils 导入错误。");
		}
		const index = getBookmarkInsertionIndex();
		let savedGuid = null;

		// Prefer PlacesTransactions so the operation participates in Undo/Redo.
		if (typeof PlacesTransactions?.NewBookmark === "function") {
			try {
				const transaction = PlacesTransactions.NewBookmark({
					parentGuid: draft.folderGuid,
					index,
					title: draft.title,
					url: draft.uri,
				});
				savedGuid = await transaction.transact();
			} catch (transactionError) {
				warn("PlacesTransactions 写入失败，改用书签数据库 API：", transactionError);
			}
		}

		if (!savedGuid) {
			const inserted = await PlacesUtils.bookmarks.insert({
				parentGuid: draft.folderGuid,
				index,
				title: draft.title,
				url: draft.uri.spec,
			});
			savedGuid = inserted?.guid || null;
		}
		if (!savedGuid) throw new Error("书签服务没有返回新书签 GUID，无法确认添加结果。");

		log(`已添加网页到文件夹：${draft.folderTitle || draft.folderGuid}`, { guid: savedGuid, index });
	}


	function readOriginalMetadataTitle(browser) {
		try {
			const doc = browser?.contentDocument;
			if (!doc) return "";
			const selectors = [
				'meta[property="og:title"]',
				'meta[name="twitter:title"]',
				'meta[property="twitter:title"]',
				'meta[name="title"]',
			];
			for (const selector of selectors) {
				const value = doc.querySelector(selector)?.getAttribute("content")?.trim();
				if (value) return value;
			}
		} catch (err) {
			// Remote content documents may not be directly readable in every build.
			warn("读取网页原始标题元数据失败，将尝试标题事件缓存：", err);
		}
		return "";
	}

	function getOriginalBookmarkTitle(browser, tab, uri) {
		const currentURL = uri?.spec || browser?.currentURI?.spec || "";
		const cached = originalPageTitles.get(browser);
		// The document title is marked `notranslate` for TWP, so it should remain
		// the source-language title. Prefer the early cache, then the protected
		// title element, then metadata/browser fallbacks.
		if (cached?.title && (!cached.url || !currentURL || cached.url === currentURL)) {
			return cached.title;
		}
		try {
			const title = normalizePageTitle(getTitleElement(browser?.contentDocument)?.textContent);
			if (title) return title;
		} catch (_) {}
		const metadataTitle = readOriginalMetadataTitle(browser);
		if (metadataTitle) return metadataTitle;
		return String(browser?.contentTitle || tab?.getAttribute("label") || currentURL).trim() || currentURL;
	}

	async function addCurrentTabToFolder(folderGuid, menuItem) {
		try {
			if (!isEnabled(PREFS.bookmarkMenu)) return;
			if (!PlacesUtils?.bookmarks?.fetch || !PlacesUtils?.bookmarks?.insert) {
				throw new Error("Places 书签数据库服务未成功加载。请检查控制台中的 PlacesUtils 导入错误。");
			}
			if (!folderGuid) {
				throw new Error("没有识别到右键目标文件夹。请在书签栏或书签菜单中的文件夹图标/名称上右键。");
			}

			const folder = await PlacesUtils.bookmarks.fetch(folderGuid);
			if (!folder || folder.type !== PlacesUtils.bookmarks.TYPE_FOLDER) {
				throw new Error(`目标文件夹无效（GUID：${folderGuid}）。请重新右键目标文件夹后操作。`);
			}

			const tab = gBrowser.selectedTab;
			const browser = tab?.linkedBrowser;
			const uri = browser?.currentURI;
			if (!uri?.spec) throw new Error("无法读取当前网页地址。");
			if (["javascript", "data"].includes(uri.scheme)) {
				throw new Error("javascript: 和 data: 页面不能保存为书签。");
			}

			const title = getOriginalBookmarkTitle(browser, tab, uri);
			const draft = {
				folderGuid,
				folderTitle: folder.title || "书签文件夹",
				uri,
				title,
			};

			// The editable title dialog is always shown; it is not optional.
			createBookmarkTitleEditor(draft, menuItem);
		} catch (err) {
			error("添加网页到文件夹失败：", err);
			try {
				Services.prompt.alert(window, "ZenDIY", `添加失败：${err.message || err}`);
			} catch (_) {}
		}
	}

	ensureBookmarkContextItem();
	log(`已启动 v${VERSION}。功能状态：`, {
		closeLeft: isEnabled(PREFS.closeLeft),
		relatedTabsAfterSource: isEnabled(PREFS.relatedTabs),
		bookmarkMenu: isEnabled(PREFS.bookmarkMenu),
		bookmarkTitleEditor: "always enabled",
		twpTitleProtection: "<title> notranslate + translate=no",
		bookmarkPosition: getStringPref(PREFS.bookmarkPosition, "end"),
	});
})();
