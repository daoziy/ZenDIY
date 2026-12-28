/*
 * ZenDIY 0.2.0
 * Target: Zen Browser 1.28b / Firefox 162.x
 *
 * Features are configurable through Sine's native mod preferences page.
 *  1. Keep related tabs opened from a Zen folder in that folder, immediately
 *     after the source tab.
 *  2. When the active tab is closed, select the visible tab immediately above
 *     it (falling back to the next visible tab at the top of the strip).
 *  3. Add the current page to a right-clicked bookmark folder, with an optional
 *     title editor and configurable top/bottom insertion position.
 *
 * This is privileged browser-chrome code. Zen internals may change between
 *     releases. Back up the profile before installing or updating this mod.
 */

(() => {
	"use strict";

	const MOD = "[ZenDIY]";
	const VERSION = "0.2.0";
	const PREF_CLOSE_MRU = "zen.tabs.select-recently-used-on-close";
	const PREFS = Object.freeze({
		folderTabs: "mod.zendiy.enable_folder_tabs",
		closeLeft: "mod.zendiy.enable_left_tab_on_close",
		bookmarkMenu: "mod.zendiy.enable_bookmark_folder_action",
		editBookmarkTitle: "mod.zendiy.edit_title_before_saving",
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

	// ---------- Zen folder: place related tabs after their opener ----------

	function isZenFolder(group) {
		return !!group && (group.isZenFolder === true || group.localName === "zen-folder");
	}

	function getOpenerTab(tab, selectedAtOpen) {
		return tab?.owner || tab?.ownerTab || tab?.openerTab ||
			tab?.linkedBrowser?.openerTab || selectedAtOpen || null;
	}

	function keepRelatedTabInFolder(tab, selectedAtOpen) {
		if (!isEnabled(PREFS.folderTabs)) return;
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

	function getBookmarkIconDataURI() {
		// Compact folder + bookmark + badge icon; encoded inline so the menu
		// item does not depend on a separately installed image file.
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
			<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#4F8CFF"/><stop offset="1" stop-color="#7257D8"/></linearGradient></defs>
			<rect x="1" y="1" width="22" height="22" rx="6" fill="url(#g)"/>
			<path d="M4.7 7.4h5.1l1.5 1.6h8v8.2c0 .8-.6 1.4-1.4 1.4H6.1c-.8 0-1.4-.6-1.4-1.4V7.4Z" fill="#fff" fill-opacity=".96"/>
			<path d="M9 10.1h6.3v6.1l-3.15-1.8L9 16.2v-6.1Z" fill="#426BD6"/>
			<circle cx="18.5" cy="6" r="4" fill="#FFC857" stroke="#fff" stroke-width="1.2"/>
			<path d="M18.5 4.1v3.8M16.6 6h3.8" stroke="#654400" stroke-width="1.25" stroke-linecap="round"/>
		</svg>`;
		return `data:image/svg+xml,${encodeURIComponent(svg)}`;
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
		item.setAttribute("style", `list-style-image: url(\"${getBookmarkIconDataURI()}\");`);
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
				status.style.color = "var(--success-color,#15803d)";
				status.textContent = "已添加到目标文件夹。";
				window.setTimeout(closeEditor, 550);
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
		if (menuItem) {
			const originalLabel = "添加网页到文件夹";
			menuItem.setAttribute("label", "已添加到此文件夹");
			window.setTimeout(() => menuItem.setAttribute("label", originalLabel), 1400);
		}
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

			const title = String(browser.contentTitle || tab.getAttribute("label") || uri.spec).trim() || uri.spec;
			const draft = {
				folderGuid,
				folderTitle: folder.title || "书签文件夹",
				uri,
				title,
			};

			if (isEnabled(PREFS.editBookmarkTitle)) {
				createBookmarkTitleEditor(draft, menuItem);
			} else {
				await saveBookmarkToFolder(draft, menuItem);
			}
		} catch (err) {
			error("添加网页到文件夹失败：", err);
			try {
				Services.prompt.alert(window, "ZenDIY", `添加失败：${err.message || err}`);
			} catch (_) {}
		}
	}

	ensureBookmarkContextItem();
	log(`已启动 v${VERSION}。功能状态：`, {
		folderTabs: isEnabled(PREFS.folderTabs),
		closeLeft: isEnabled(PREFS.closeLeft),
		bookmarkMenu: isEnabled(PREFS.bookmarkMenu),
		editBookmarkTitle: isEnabled(PREFS.editBookmarkTitle),
		bookmarkPosition: getStringPref(PREFS.bookmarkPosition, "end"),
	});
})();
