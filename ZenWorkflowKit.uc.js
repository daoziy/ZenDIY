/*
 * Zen Workflow Kit
 * Target: Zen Browser 1.28b / Firefox 162.x
 *
 * Features:
 *  1. Open related tabs from a Zen folder directly after their source tab
 *     and keep them inside the same Zen folder.
 *  2. Prefer the previous (left/above) visible tab when the selected tab closes.
 *  3. Add a native Places context-menu command to bookmark the current tab
 *     directly into a right-clicked bookmark folder.
 *
 * This script uses privileged browser-chrome APIs. Keep a backup of your
 * profile before installing, and disable it if a Zen update changes internals.
 */

(() => {
	"use strict";

	const MOD = "[ZenWorkflowKit]";
	const PREF_CLOSE_MRU = "zen.tabs.select-recently-used-on-close";
	const BOOKMARK_ITEM_ID = "zen-workflow-kit-bookmark-current-in-folder";
	const BOOKMARK_SEPARATOR_ID = "zen-workflow-kit-bookmark-separator";

	if (window.__zenWorkflowKitLoaded) return;
	window.__zenWorkflowKitLoaded = true;

	const log = (...args) => console.info(MOD, ...args);
	const warn = (...args) => console.warn(MOD, ...args);
	const error = (...args) => console.error(MOD, ...args);

	if (!window.gBrowser || !window.Services) {
		warn("未找到 gBrowser / Services，脚本未启动。");
		return;
	}

	const tabContainer = gBrowser.tabContainer;

	// Disable Zen's MRU-on-close preference. The close handler below then
	// explicitly chooses the left/previous visible tab.
	try {
		Services.prefs.setBoolPref(PREF_CLOSE_MRU, false);
	} catch (err) {
		warn("无法设置关闭标签偏好：", err);
	}

	function isUsableTab(tab, closingTab) {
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

		// Prefer the tab immediately above/left in the actual tab order.
		for (let i = index - 1; i >= 0; i--) {
			if (isUsableTab(tabs[i], closingTab)) return tabs[i];
		}

		// At the beginning of the strip, fall back to the next visible tab.
		for (let i = index + 1; i < tabs.length; i++) {
			if (isUsableTab(tabs[i], closingTab)) return tabs[i];
		}
		return null;
	}

	function onTabClose(event) {
		const closingTab = event.target;
		if (!closingTab || closingTab !== gBrowser.selectedTab) return;
		if (event.detail?.adoptedBy) return; // A tab moving to another window is not a user close.

		const target = getPreviousVisibleTab(closingTab);
		if (!target) return;

		// TabClose fires before teardown. Selecting on the next task lets Zen
		// finish removing the closing tab before we apply the deterministic focus.
		window.setTimeout(() => {
			try {
				if (!window.closed && isUsableTab(target, closingTab) && gBrowser.selectedTab !== target) {
					gBrowser.selectedTab = target;
				}
			} catch (err) {
				warn("关闭标签后切换到左侧标签失败：", err);
			}
		}, 0);
	}

	function isZenFolder(group) {
		return !!group && (group.isZenFolder === true || group.localName === "zen-folder");
	}

	function getOpenerTab(tab, selectedAtOpen) {
		return tab?.owner || tab?.ownerTab || tab?.openerTab ||
			tab?.linkedBrowser?.openerTab || selectedAtOpen || null;
	}

	function keepRelatedTabInFolder(tab, selectedAtOpen) {
		if (!tab || !tab.isConnected || tab === selectedAtOpen) return;

		const owner = getOpenerTab(tab, selectedAtOpen);
		if (!owner || !owner.isConnected) return;

		const folder = owner.group;
		if (!isZenFolder(folder)) return;

		try {
			// Zen's native folder element exposes addTabs(); it handles unpinning
			// and updating its own collapsed/live-folder state.
			if (tab.group !== folder) {
				if (typeof folder.addTabs !== "function") {
					warn("来源标签属于文件夹，但当前文件夹没有 addTabs() 接口。");
					return;
				}
				folder.addTabs([tab]);
			}

			// Zen's native addTabs() appends to the folder. Move the new tab
			// immediately after its opener instead.
			if (typeof gBrowser.moveTabAfter === "function") {
				gBrowser.moveTabAfter(tab, owner);
			} else {
				const ownerIndex = Array.from(gBrowser.tabs).indexOf(owner);
				if (ownerIndex >= 0 && typeof gBrowser.moveTabTo === "function") {
					gBrowser.moveTabTo(tab, { tabIndex: ownerIndex + 1 });
				}
			}

			log("已将新标签放到来源标签右侧，并归入同一文件夹。");
		} catch (err) {
			warn("整理文件夹新标签失败：", err);
		}
	}

	function onTabOpen(event) {
		const tab = event.target;
		// TabOpen fires before the foreground TabSelect event. Capturing the
		// current tab here also covers cases where the caller did not set ownerTab.
		const selectedAtOpen = gBrowser.selectedTab;
		window.setTimeout(() => keepRelatedTabInFolder(tab, selectedAtOpen), 0);
	}

	// ---- Bookmark folder context-menu command -----------------------------

	let PlacesUtils;
	let PlacesUIUtils;
	let PlacesTransactions;

	try {
		({ PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"));
		({ PlacesUIUtils } = ChromeUtils.importESModule("resource:///modules/PlacesUIUtils.sys.mjs"));
		({ PlacesTransactions } = ChromeUtils.importESModule("resource://gre/modules/PlacesTransactions.sys.mjs"));
	} catch (err) {
		warn("书签菜单模块导入失败；标签功能仍可使用：", err);
	}

	function findPlacesNode(trigger) {
		let element = trigger;
		while (element) {
			if (element._placesNode) return element._placesNode;
			element = element.parentElement;
		}

		try {
			const view = trigger && PlacesUIUtils?.getViewForNode?.(trigger);
			if (view?.selectedNode) return view.selectedNode;
		} catch (_) {}

		return null;
	}

	function getFolderGuid(node) {
		if (!node) return null;
		const guid = node.bookmarkGuid || node.guid || null;
		if (!guid) return null;

		try {
			if (typeof PlacesUtils?.nodeIsFolder === "function" && PlacesUtils.nodeIsFolder(node)) {
				return guid;
			}
		} catch (_) {}

		// Fallback for Places folder nodes whose type helper differs by build.
		if (node.container === true && (node.bookmarkGuid || node.guid)) return guid;
		return null;
	}

	function ensureBookmarkContextItem() {
		const popup = document.getElementById("placesContext");
		if (!popup || popup.dataset.zenWorkflowKitBound === "true") return;
		popup.dataset.zenWorkflowKitBound = "true";

		const separator = document.createXULElement("menuseparator");
		separator.id = BOOKMARK_SEPARATOR_ID;
		separator.hidden = true;

		const item = document.createXULElement("menuitem");
		item.id = BOOKMARK_ITEM_ID;
		item.setAttribute("label", "收藏当前网页到此文件夹");
		item.setAttribute("class", "menuitem-iconic");
		item.hidden = true;
		item.addEventListener("command", () => addCurrentTabToFolder(item.dataset.folderGuid, item));

		popup.appendChild(separator);
		popup.appendChild(item);

		popup.addEventListener("popupshowing", () => {
			const trigger = popup.triggerNode || PlacesUIUtils?.lastContextMenuTriggerNode || null;
			const node = findPlacesNode(trigger);
			const folderGuid = getFolderGuid(node);
			const show = !!folderGuid;

			separator.hidden = !show;
			item.hidden = !show;
			item.disabled = !show;
			if (show) item.dataset.folderGuid = folderGuid;
			else delete item.dataset.folderGuid;
		}, true);

		log("已添加书签文件夹右键命令。");
	}

	async function addCurrentTabToFolder(folderGuid, menuItem) {
		try {
			if (!folderGuid || !PlacesUtils || !PlacesTransactions) {
				throw new Error("书签服务不可用或目标文件夹无效。");
			}

			const folder = await PlacesUtils.bookmarks.fetch(folderGuid);
			if (!folder || folder.type !== PlacesUtils.bookmarks.TYPE_FOLDER) {
				throw new Error("右键目标不是有效的书签文件夹。");
			}

			const tab = gBrowser.selectedTab;
			const browser = tab?.linkedBrowser;
			const uri = browser?.currentURI;
			if (!uri?.spec || uri.schemeIs("javascript") || uri.schemeIs("data")) {
				throw new Error("当前页面地址不能作为书签保存。");
			}

			const title = (browser.contentTitle || tab.getAttribute("label") || uri.spec).trim();
			const transaction = PlacesTransactions.NewBookmark({
				parentGuid: folderGuid,
				index: 0,
				title,
				url: uri,
			});
			await transaction.transact();

			// No extra dialog: the bookmark is inserted at the top of the
			// right-clicked folder and remains undoable through Places history.
			log(`已收藏到文件夹：${folder.title || folderGuid}`);
			if (menuItem) {
				menuItem.setAttribute("label", "已收藏到此文件夹");
				window.setTimeout(() => menuItem.setAttribute("label", "收藏当前网页到此文件夹"), 1600);
			}
		} catch (err) {
			error("收藏当前网页失败：", err);
			try {
				Services.prompt.alert(window, "Zen Workflow Kit", `收藏失败：${err.message || err}`);
			} catch (_) {}
		}
	}

	// Bind events only once in each browser window.
	tabContainer.addEventListener("TabOpen", onTabOpen, true);
	tabContainer.addEventListener("TabClose", onTabClose, true);
	ensureBookmarkContextItem();

	log("已启动。文件夹新标签、关闭后左侧标签、书签文件夹快捷收藏均已启用。");
})();
