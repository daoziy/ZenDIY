/*
 * ZenDIY 0.2.12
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
	const VERSION = "0.2.12";
	const PREF_CLOSE_MRU = "zen.tabs.select-recently-used-on-close";
	const PREFS = Object.freeze({
		closeLeft: "mod.zendiy.enable_left_tab_on_close",
		relatedTabs: "mod.zendiy.open_related_tabs_after_current",
		bookmarkMenu: "mod.zendiy.enable_bookmark_folder_action",
		bookmarkPosition: "mod.zendiy.bookmark_position",
		bookmarkEditorPosition: "mod.zendiy.bookmark_editor_position",
		bookmarkEditorReference: "mod.zendiy.bookmark_editor_reference",
	});
	const BOOKMARK_ITEM_ID = "zendiy-add-page-to-folder";
	const BOOKMARK_POSITION_ITEM_ID = "zendiy-bookmark-position-settings";
	const BOOKMARK_SEPARATOR_ID = "zendiy-bookmark-folder-separator";
	const BOOKMARK_POSITION_CHOICES = Object.freeze([
		{ value: "top-left", label: "左上", glyph: "↖" },
		{ value: "top-center", label: "上方居中", glyph: "↑" },
		{ value: "top-right", label: "右上", glyph: "↗" },
		{ value: "middle-left", label: "左侧居中", glyph: "←" },
		{ value: "center", label: "正中央", glyph: "●" },
		{ value: "middle-right", label: "右侧居中", glyph: "→" },
		{ value: "bottom-left", label: "左下", glyph: "↙" },
		{ value: "bottom-center", label: "下方居中", glyph: "↓" },
		{ value: "bottom-right", label: "右下", glyph: "↘" },
	]);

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

	function setStringPref(name, value) {
		try {
			Services.prefs.setStringPref(name, String(value));
			return true;
		} catch (err) {
			warn(`保存设置失败（${name}）：`, err);
			return false;
		}
	}

	function isEnabled(name) {
		return getBoolPref(name, true);
	}

	let activeBookmarkEditor = null;
	let repositionActiveBookmarkEditor = null;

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
		if (typeof originalRemoveTab !== "function" || originalRemoveTab.__zenDIYWrapped) {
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
		wrappedRemoveTab.__zenDIYWrapped = true;
		wrappedRemoveTab.__zenDIYOriginal = originalRemoveTab;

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
	let PlacesUIUtils = window.PlacesUIUtils || null;
	if (!PlacesUIUtils) {
		try {
			PlacesUIUtils = ChromeUtils.importESModule("resource:///modules/PlacesUIUtils.sys.mjs").PlacesUIUtils || null;
		} catch (_) {
			// Optional helper only; folder context detection has independent fallbacks.
		}
	}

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
		item.setAttribute("image", getBookmarkIconDataURI());
		item.setAttribute("style", `list-style-image: url(\"${getBookmarkIconDataURI()}\") !important;`);
		item.hidden = true;
		item.addEventListener("command", () => addCurrentTabToFolder(item.dataset.folderGuid, item));

		const positionItem = document.createXULElement("menuitem");
		positionItem.id = BOOKMARK_POSITION_ITEM_ID;
		positionItem.setAttribute("label", "设置添加窗口位置…");		
		positionItem.setAttribute("tooltiptext", "选择添加网页窗口的九宫格位置及参照区域");
		positionItem.hidden = true;
		positionItem.addEventListener("command", openBookmarkEditorPositionSettings);

		popup.appendChild(separator);
		popup.appendChild(item);
		popup.appendChild(positionItem);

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
			if (!folderGuid) folderGuid = getFolderGuid(popup._view?.selectedNode || null);

			const isFolderTarget = !!folderGuid;
			const showBookmarkAction = isFolderTarget && isEnabled(PREFS.bookmarkMenu);
			separator.hidden = !isFolderTarget;
			item.hidden = !showBookmarkAction;
			item.disabled = !showBookmarkAction;
			positionItem.hidden = !isFolderTarget;
			positionItem.disabled = !isFolderTarget;

			if (isFolderTarget) item.dataset.folderGuid = folderGuid;
			else delete item.dataset.folderGuid;
		}, false);

		log("已添加书签文件夹右键命令及窗口位置设置入口。", {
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

	function getBookmarkEditorPosition() {
		const value = getStringPref(PREFS.bookmarkEditorPosition, "top-center");
		return BOOKMARK_POSITION_CHOICES.some(choice => choice.value === value) ? value : "top-center";
	}

	function getBookmarkEditorReference() {
		const value = getStringPref(PREFS.bookmarkEditorReference, "window");
		return value === "web" ? "web" : "window";
	}

	function openBookmarkEditorPositionSettings() {
		const createHTML = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
		document.getElementById("zendiy-bookmark-position-settings")?.remove();

		const panel = createHTML("section");
		panel.id = "zendiy-bookmark-position-settings";
		panel.setAttribute("role", "dialog");
		panel.setAttribute("aria-modal", "false");
		panel.setAttribute("aria-label", "添加窗口位置设置");
		panel.style.cssText = [
			"position:fixed", "z-index:2147483646", "top:50%", "left:50%", "transform:translate(-50%,-50%)",
			"box-sizing:border-box", "width:min(360px,calc(100vw - 32px))", "padding:18px",
			"border:1px solid var(--arrowpanel-border-color,rgba(0,0,0,.16))", "border-radius:16px",
			"background:var(--arrowpanel-background,#fff)", "color:var(--arrowpanel-color,#202124)",
			"box-shadow:0 14px 42px rgba(0,0,0,.28)", "font:menu", "display:flex", "flex-direction:column", "gap:13px",
		].join(";");

		const heading = createHTML("div");
		heading.textContent = "添加窗口位置设置";
		heading.style.cssText = "font-size:15px;font-weight:700;";

		const positionLabel = createHTML("div");
		positionLabel.textContent = "默认弹出位置（九宫格）";
		positionLabel.style.cssText = "font-size:12px;font-weight:650;";

		const grid = createHTML("div");
		grid.setAttribute("role", "group");
		grid.setAttribute("aria-label", "选择窗口默认位置");
		grid.style.cssText = "display:grid;grid-template-columns:repeat(3,1fr);gap:7px;width:100%;max-width:252px;margin:0 auto;";

		const gridButtons = new Map();
		const renderGridSelection = () => {
			const selected = getBookmarkEditorPosition();
			for (const [value, button] of gridButtons) {
				const active = value === selected;
				button.setAttribute("aria-pressed", String(active));
				button.style.background = active ? "var(--button-primary-bgcolor,#2563eb)" : "var(--button-bgcolor,rgba(127,127,127,.10))";
				button.style.color = active ? "var(--button-primary-color,#fff)" : "var(--button-color,inherit)";
				button.style.borderColor = active ? "transparent" : "var(--button-border-color,rgba(127,127,127,.25))";
			}
		};

		for (const choice of BOOKMARK_POSITION_CHOICES) {
			const button = createHTML("button");
			button.type = "button";
			button.title = choice.label;
			button.setAttribute("aria-label", choice.label);
			button.style.cssText = [
				"height:58px", "min-width:0", "display:flex", "flex-direction:column",
				"align-items:center", "justify-content:center", "gap:2px", "border:1px solid",
				"border-radius:10px", "cursor:pointer", "font:inherit", "transition:background .12s,border-color .12s",
			].join(";");
			const glyph = createHTML("span");
			glyph.textContent = choice.glyph;
			glyph.style.cssText = "font-size:20px;line-height:1;";
			const caption = createHTML("span");
			caption.textContent = choice.label;
			caption.style.cssText = "font-size:10px;white-space:nowrap;";
			button.append(glyph, caption);
			button.addEventListener("click", () => {
				if (setStringPref(PREFS.bookmarkEditorPosition, choice.value)) {
					renderGridSelection();
					repositionActiveBookmarkEditor?.();
				}
			});
			gridButtons.set(choice.value, button);
			grid.appendChild(button);
		}

		const referenceLabel = createHTML("div");
		referenceLabel.textContent = "位置参照区域";
		referenceLabel.style.cssText = "font-size:12px;font-weight:650;margin-top:2px;";

		const referenceChoices = createHTML("div");
		referenceChoices.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:7px;";
		const referenceButtons = new Map();
		const renderReferenceSelection = () => {
			const selected = getBookmarkEditorReference();
			for (const [value, button] of referenceButtons) {
				const active = value === selected;
				button.setAttribute("aria-pressed", String(active));
				button.style.background = active ? "var(--button-primary-bgcolor,#2563eb)" : "var(--button-bgcolor,rgba(127,127,127,.10))";
				button.style.color = active ? "var(--button-primary-color,#fff)" : "var(--button-color,inherit)";
				button.style.borderColor = active ? "transparent" : "var(--button-border-color,rgba(127,127,127,.25))";
			}
		};
		for (const choice of [
			{ value: "web", label: "网页区域", description: "不含左侧标签栏" },
			{ value: "window", label: "整个浏览器窗口", description: "包含左侧标签栏" },
		]) {
			const button = createHTML("button");
			button.type = "button";
			button.style.cssText = [
				"min-height:52px", "padding:7px 8px", "display:flex", "flex-direction:column",
				"align-items:center", "justify-content:center", "gap:3px", "border:1px solid",
				"border-radius:10px", "cursor:pointer", "font:inherit",
			].join(";");
			const title = createHTML("span");
			title.textContent = choice.label;
			title.style.cssText = "font-size:12px;font-weight:650;";
			const desc = createHTML("span");
			desc.textContent = choice.description;
			desc.style.cssText = "font-size:10px;opacity:.72;";
			button.append(title, desc);
			button.addEventListener("click", () => {
				if (setStringPref(PREFS.bookmarkEditorReference, choice.value)) {
					renderReferenceSelection();
					repositionActiveBookmarkEditor?.();
				}
			});
			referenceButtons.set(choice.value, button);
			referenceChoices.appendChild(button);
		}

		const hint = createHTML("div");
		hint.textContent = "选择后立即保存；打开新的添加窗口时按此位置弹出。也可随时拖动窗口。";
		hint.style.cssText = "font-size:11px;line-height:1.5;opacity:.7;";

		const footer = createHTML("div");
		footer.style.cssText = "display:flex;justify-content:flex-end;margin-top:1px;";
		const done = createHTML("button");
		done.type = "button";
		done.textContent = "完成";
		done.style.cssText = "height:32px;padding:0 16px;border:0;border-radius:8px;background:var(--button-primary-bgcolor,#2563eb);color:var(--button-primary-color,#fff);font:inherit;font-size:12px;font-weight:650;cursor:pointer;";
		done.addEventListener("click", () => panel.remove());
		footer.appendChild(done);

		panel.append(heading, positionLabel, grid, referenceLabel, referenceChoices, hint, footer);
		document.documentElement.appendChild(panel);
		renderGridSelection();
		renderReferenceSelection();
		panel.addEventListener("keydown", event => {
			if (event.key === "Escape") panel.remove();
		});
	}

	function createBookmarkTitleEditor(draft, menuItem) {
		const createHTML = tag => document.createElementNS("http://www.w3.org/1999/xhtml", tag);
		const oldEditor = document.getElementById("zendiy-bookmark-title-editor");
		oldEditor?.remove();

		// Non-modal floating editor: no full-window backdrop, no page-wide event
		// interception, and no aria-modal=true. The web page remains interactive.
		const dialog = createHTML("section");
		dialog.id = "zendiy-bookmark-title-editor";
		dialog.setAttribute("role", "dialog");
		dialog.setAttribute("aria-modal", "false");
		dialog.setAttribute("aria-labelledby", "zendiy-bookmark-title-heading");
		dialog.style.cssText = [
			"position:fixed", "z-index:2147483647", "top:16px", "left:16px", "right:auto",
			"box-sizing:border-box", "width:min(390px,calc(100vw - 28px))",
			"max-height:calc(100vh - 28px)", "overflow:auto", "padding:17px 18px 15px",
			"border:1px solid var(--arrowpanel-border-color,rgba(0,0,0,.16))",
			"border-radius:14px", "background:var(--arrowpanel-background,#fff)",
			"color:var(--arrowpanel-color,#202124)",
			"box-shadow:0 12px 38px rgba(0,0,0,.24)",
			"font:menu", "display:flex", "flex-direction:column", "gap:11px",
		].join(";");

		const heading = createHTML("div");
		heading.id = "zendiy-bookmark-title-heading";
		heading.style.cssText = [
			"display:flex", "align-items:center", "justify-content:space-between", "gap:12px",
			"font-size:15px", "font-weight:650", "letter-spacing:.1px",
			"cursor:grab", "user-select:none", "-moz-user-select:none", "padding:1px 0 3px",
		].join(";");

		const headingTitle = createHTML("span");
		headingTitle.textContent = "添加网页到文件夹";
		const headingTools = createHTML("div");
		headingTools.style.cssText = "display:flex;align-items:center;gap:9px;";
		const positionSettingsButton = createHTML("button");
		positionSettingsButton.type = "button";
		positionSettingsButton.textContent = "⚙ 位置";
		positionSettingsButton.title = "设置添加窗口默认位置";
		positionSettingsButton.style.cssText = "height:25px;padding:0 8px;border:1px solid var(--button-border-color,rgba(127,127,127,.25));border-radius:7px;background:var(--button-bgcolor,rgba(127,127,127,.08));color:inherit;font:inherit;font-size:11px;cursor:pointer;";
		positionSettingsButton.addEventListener("click", openBookmarkEditorPositionSettings);
		const dragHint = createHTML("span");
		dragHint.textContent = "⠿ 可拖动";
		dragHint.style.cssText = "font-size:11px;font-weight:400;opacity:.5;white-space:nowrap;";
		headingTools.append(positionSettingsButton, dragHint);
		heading.append(headingTitle, headingTools);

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
		document.documentElement.appendChild(dialog);

		// Position is selected through the 3x3 settings panel. The reference can
		// be either the visible web viewport or the entire Zen browser window.
		const positionParts = () => {
			const value = getBookmarkEditorPosition();
			const [row, column] = value.split("-").length === 2
				? value.split("-")
				: value === "center" ? ["middle", "center"] : ["top", "center"];
			return { row, column };
		};
		const getReferenceArea = () => {
			if (getBookmarkEditorReference() === "web") {
				const rect = gBrowser.selectedBrowser?.getBoundingClientRect?.();
				if (rect && rect.width > 0 && rect.height > 0) {
					return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
				}
			}
			return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
		};
		const placeInitially = () => {
			const panelRect = dialog.getBoundingClientRect();
			const area = getReferenceArea();
			const { row, column } = positionParts();
			const margin = 16;
			let left = column === "left"
				? area.left + margin
				: column === "right"
					? area.right - panelRect.width - margin
					: area.left + (area.width - panelRect.width) / 2;
			let top = row === "top"
				? area.top + margin
				: row === "bottom"
					? area.bottom - panelRect.height - margin
					: area.top + (area.height - panelRect.height) / 2;

			const minLeft = Math.max(8, area.left + margin);
			const maxLeft = Math.max(minLeft, Math.min(window.innerWidth - panelRect.width - 8, area.right - panelRect.width - margin));
			const minTop = Math.max(8, area.top + margin);
			const maxTop = Math.max(minTop, Math.min(window.innerHeight - panelRect.height - 8, area.bottom - panelRect.height - margin));
			left = Math.max(minLeft, Math.min(maxLeft, left));
			top = Math.max(minTop, Math.min(maxTop, top));
			dialog.style.left = `${left}px`;
			dialog.style.top = `${top}px`;
			dialog.style.right = "auto";
			dialog.style.bottom = "auto";
			dialog.style.transform = "none";
		};
		activeBookmarkEditor = dialog;

		let dragState = null;
		let userDraggedEditor = false;		
		repositionActiveBookmarkEditor = () => {
			userDraggedEditor = false;
			placeInitially();
		};
		placeInitially();
		const onPointerMove = event => {
			if (!dragState) return;
			userDraggedEditor = true;
			const rect = dialog.getBoundingClientRect();
			const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
			const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
			const left = Math.max(8, Math.min(maxLeft, event.clientX - dragState.offsetX));
			const top = Math.max(8, Math.min(maxTop, event.clientY - dragState.offsetY));
			dialog.style.left = `${left}px`;
			dialog.style.top = `${top}px`;
		};
		const onPointerUp = () => {
			if (!dragState) return;
			dragState = null;
			heading.style.cursor = "grab";
			window.removeEventListener("pointermove", onPointerMove, true);
			window.removeEventListener("pointerup", onPointerUp, true);
			window.removeEventListener("pointercancel", onPointerUp, true);
		};
		heading.addEventListener("pointerdown", event => {
			if (event.button !== 0 || event.target.closest?.("button,input")) return;
			const rect = dialog.getBoundingClientRect();
			dragState = {
				offsetX: event.clientX - rect.left,
				offsetY: event.clientY - rect.top,
			};
			heading.style.cursor = "grabbing";
			window.addEventListener("pointermove", onPointerMove, true);
			window.addEventListener("pointerup", onPointerUp, true);
			window.addEventListener("pointercancel", onPointerUp, true);
			event.preventDefault();
		});

		let finished = false;
		const closeEditor = () => {
			if (finished) return;
			finished = true;
			onPointerUp();
			window.removeEventListener("resize", onResize);
			const restoreBrowserFocus = dialog.contains(document.activeElement);
			dialog.remove();
			document.getElementById("zendiy-bookmark-position-settings")?.remove();
			if (activeBookmarkEditor === dialog) {
				activeBookmarkEditor = null;
				repositionActiveBookmarkEditor = null;
			}
			if (restoreBrowserFocus) {
				window.setTimeout(() => {
					try { gBrowser.selectedBrowser?.focus(); } catch (_) {}
				}, 0);
			}
		};
		const onResize = () => {
			if (!userDraggedEditor) {
				placeInitially();
				return;
			}
			const rect = dialog.getBoundingClientRect();
			const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, rect.left));
			const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, rect.top));
			dialog.style.left = `${left}px`;
			dialog.style.top = `${top}px`;
		};
		window.addEventListener("resize", onResize);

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
		dialog.addEventListener("keydown", event => {
			if (event.key === "Escape") {
				event.preventDefault();
				closeEditor();
			} else if (event.key === "Enter" && event.target === input) {
				event.preventDefault();
				submit();
			}
		});

		// Selecting the title remains convenient, but focus is not trapped:
		// clicking or scrolling anywhere outside this small card interacts with
		// the underlying web page normally.
		window.requestAnimationFrame(() => {
			if (!finished) {
				input.focus();
				input.select();
			}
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


	function normalizeBookmarkTitle(value) {
		return String(value || "").replace(/\s+/g, " ").trim();
	}

	function getCurrentBookmarkTitle(browser, tab, uri) {
		const currentURL = uri?.spec || browser?.currentURI?.spec || "";
		// The companion Tampermonkey script keeps the document <title> in its
		// original language. Read Gecko's current tab title; fall back to the URL.
		const browserTitle = normalizeBookmarkTitle(browser?.contentTitle || tab?.getAttribute("label"));
		return browserTitle || currentURL;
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

			const title = getCurrentBookmarkTitle(browser, tab, uri);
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
		bookmarkPosition: getStringPref(PREFS.bookmarkPosition, "end"),
		bookmarkEditorPosition: getBookmarkEditorPosition(),
		bookmarkEditorReference: getBookmarkEditorReference(),
	});
})();
