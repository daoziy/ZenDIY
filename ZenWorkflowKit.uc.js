/*
 * Zen Workflow Kit 0.1.1
 * Target: Zen Browser 1.28b / Firefox 162.x
 *
 * Features:
 *  1. Keep related tabs opened from a Zen folder in that folder, immediately
 *     after the source tab.
 *  2. When the active tab is closed, select the visible tab immediately above
 *     it (falling back to the next visible tab at the top of the strip).
 *  3. Add a context-menu command to save the current page directly into the
 *     bookmark folder that was right-clicked.
 *
 * This is privileged browser-chrome code. Zen internals may change between
 *     releases. Back up the profile before installing or updating this mod.
 */

(() => {
	"use strict";

	const MOD = "[ZenWorkflowKit]";
	const VERSION = "0.1.1";
	const PREF_CLOSE_MRU = "zen.tabs.select-recently-used-on-close";
	const BOOKMARK_ITEM_ID = "zen-workflow-kit-bookmark-current-in-folder";
	const BOOKMARK_SEPARATOR_ID = "zen-workflow-kit-bookmark-separator";

	if (window.__zenWorkflowKitLoaded) return;
	if (!window.gBrowser || !window.Services) {
		console.warn(MOD, "未找到 gBrowser / Services，脚本未启动。");
		return;
	}
	window.__zenWorkflowKitLoaded = true;

	const log = (...args) => console.info(MOD, ...args);
	const warn = (...args) => console.warn(MOD, ...args);
	const error = (...args) => console.error(MOD, ...args);
	const tabContainer = gBrowser.tabContainer;

	// ---------- Shared browser helpers ----------

	try {
		Services.prefs.setBoolPref(PREF_CLOSE_MRU, false);
	} catch (err) {
		warn("无法关闭 Zen 的最近使用标签优先行为：", err);
	}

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
			const wasSelected = closingTab === this.selectedTab;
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

	// ---------- Zen folder: place related tabs after their opener ----------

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
			if (tab.group !== folder) {
				if (typeof folder.addTabs !== "function") {
					warn("来源标签属于文件夹，但当前文件夹没有 addTabs() 接口。");
					return;
				}
				folder.addTabs([tab]);
			}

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
		const selectedAtOpen = gBrowser.selectedTab;
		window.setTimeout(() => keepRelatedTabInFolder(tab, selectedAtOpen), 0);
	}

	tabContainer.addEventListener("TabOpen", onTabOpen, true);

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

		// Bubble phase lets Firefox's own Places context-menu handler populate
		// popup._view before we inspect the selected result node.
		popup.addEventListener("popupshowing", () => {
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

	async function addCurrentTabToFolder(folderGuid, menuItem) {
		try {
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

			const title = String(browser.contentTitle || tab.getAttribute("label") || uri.spec).trim() || uri.spec;
			let savedGuid = null;

			// Prefer the official transaction path so Undo/Redo remains available.
			if (typeof PlacesTransactions?.NewBookmark === "function") {
				try {
					const transaction = PlacesTransactions.NewBookmark({
						parentGuid: folderGuid,
						index: 0,
						title,
						url: uri,
					});
					savedGuid = await transaction.transact();
				} catch (transactionError) {
					warn("PlacesTransactions 写入失败，改用书签数据库 API：", transactionError);
				}
			}

			// The direct Bookmarks API is a reliable fallback if the transaction
			// module is unavailable or the build has changed its transaction API.
			if (!savedGuid) {
				const inserted = await PlacesUtils.bookmarks.insert({
					parentGuid: folderGuid,
					index: 0,
					title,
					url: uri.spec,
				});
				savedGuid = inserted?.guid || null;
			}
			if (!savedGuid) throw new Error("书签服务没有返回新书签 GUID，无法确认收藏结果。");

			log(`已收藏到文件夹：${folder.title || folderGuid}`, { guid: savedGuid });
			if (menuItem) {
				const originalLabel = "收藏当前网页到此文件夹";
				menuItem.setAttribute("label", "已收藏到此文件夹");
				window.setTimeout(() => menuItem.setAttribute("label", originalLabel), 1400);
			}
		} catch (err) {
			error("收藏当前网页失败：", err);
			try {
				Services.prompt.alert(window, "Zen Workflow Kit", `收藏失败：${err.message || err}`);
			} catch (_) {}
		}
	}

	ensureBookmarkContextItem();
	log(`已启动 v${VERSION}。文件夹新标签、关闭后上方标签、书签文件夹快捷收藏均已启用。`);
})();
