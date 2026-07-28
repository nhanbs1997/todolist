(function () {
        // Dữ liệu được lưu tự động lên Firebase Firestore (REST API, không cần SDK).
        let state = {
          tasks: [],
          collapsed: {},
          events: [],
          calendarTasks: [], // {id, text, date, start, end, repeatDays:[0-6]} — tạo bằng kéo-thả trên lịch
          focusMode: {},
          todayTask: null,
          tomorrowTask: null,
          lastRolloverDate: null,
          completedArchive: {}, // { "yyyy-mm-dd": [{id, taskId, text, time}] } — lưu việc đã hoàn thành theo ngày
          collapsedArchive: {}, // { "yyyy-mm-dd": true/false } — trạng thái thu gọn từng ngày trong lịch sử
          collapsedSections: {}, // { sectionKey: true/false } — ẩn/hiện từng mục lớn
          savedAt: 0, // timestamp lần lưu gần nhất, dùng để chọn bản mới nhất giữa Firebase và bản sao cục bộ
          showCompletedTasks: false, // false = ẩn các task/kiến thức đã hoàn thành khỏi danh sách chính
          money: {
            entries: {}, // { "yyyy-mm": { balance, chi } } — Thu được tự tính từ đây
          },
          ideas: [], // {id, text} — ý tưởng chờ, click vào để nhảy thẳng vào Doing
          music: [], // {id, url, videoId, title, categoryId} — thư viện nhạc từ link YouTube
          musicCategories: [], // {id, name} — danh mục do người dùng tạo
          trash: [], // {id, node, parentId, deletedAt} — task đã xoá, có thể khôi phục
        };
        let weekOffset = 0;
        let dayOffset = 0;
        let calView = "week";
        let tickInterval = null;
        let dragInfo = null;
        let moneyViewMonth = currentMonthKey();
        let searchQuery = "";
        let deferredInstallPrompt = null;
        let nowPlayingMusicId = null;
        let musicIsPaused = false;
        let musicPlayerExpanded = false;
        let activeMusicCategoryId = "all";
        let ytPlayer = null;
        let autoSaveTimer = null;
        const FILE_NAME = "todolist-data.json";
        const APP_TABS = [
          { id: "dashboard", icon: "◈", label: "Tổng quan", description: "Nhịp độ và ưu tiên trong tuần" },
          { id: "tasks", icon: "✓", label: "Công việc", description: "Task, tiến độ và hạn hoàn thành" },
          { id: "ideas", icon: "✦", label: "Ý tưởng", description: "Ghi nhanh và bắt đầu thực hiện" },
          { id: "music", icon: "♫", label: "Âm nhạc", description: "Danh sách nhạc tập trung" },
          { id: "finance", icon: "₫", label: "Tài chính", description: "Theo dõi thu chi theo tháng" },
          { id: "calendar", icon: "◫", label: "Lịch", description: "Kế hoạch theo ngày và tuần" },
          { id: "history", icon: "◷", label: "Lịch sử", description: "Các công việc đã hoàn thành" },
          { id: "trash", icon: "⌫", label: "Thùng rác", description: "Khôi phục hoặc xóa dữ liệu" },
        ];
        let activeTab = "dashboard";
        let rootAddKind = null;
        try {
          const savedTab = localStorage.getItem("todolist_active_tab");
          if (APP_TABS.some((tab) => tab.id === savedTab)) activeTab = savedTab;
        } catch (e) {}

        const FIREBASE_PROJECT_ID = "deft-processor-414510";
        const FIRESTORE_DOC_URL = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/todolist_data/main`;

        const DAY_NAMES = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
        const ROW_H = 60;
        const CAL_HOUR_START = 8; // lịch chỉ hiển thị từ 8h đến 24h
        let calZCounter = 1; // các task xuất hiện/được đặt sau sẽ có z-index cao hơn

        function genId(p) {
          return (
            p +
            "_" +
            Date.now().toString(36) +
            Math.random().toString(36).slice(2, 6)
          );
        }

        const LOCAL_BACKUP_KEY = "todolist_state_backup_v1";

        function applyParsedState(parsed) {
          state.tasks = parsed.tasks || [];
          state.collapsed = parsed.collapsed || {};
          state.events = parsed.events || [];
          state.focusMode = parsed.focusMode || {};
          state.todayTask = parsed.todayTask || null;
          state.tomorrowTask = parsed.tomorrowTask || null;
          state.lastRolloverDate = parsed.lastRolloverDate || null;
          state.calendarTasks = parsed.calendarTasks || [];
          state.completedArchive = parsed.completedArchive || {};
          state.collapsedArchive = parsed.collapsedArchive || {};
          state.collapsedSections = parsed.collapsedSections || {};
          state.savedAt = parsed.savedAt || 0;
          state.showCompletedTasks = !!parsed.showCompletedTasks;
          state.money = parsed.money && parsed.money.entries
            ? parsed.money
            : { entries: {} };
          state.ideas = parsed.ideas || [];
          state.music = (parsed.music || []).map((item) => ({
            ...item,
            categoryId: item.categoryId || null,
          }));
          state.musicCategories = Array.isArray(parsed.musicCategories)
            ? parsed.musicCategories.filter(
                (category) => category && category.id && category.name,
              )
            : [];
          state.trash = parsed.trash || [];
          state.tasks.forEach(ensureNodeFields);
        }

        // ---------- Firestore load/save (silent, auto) ----------
        // Luôn lưu thêm 1 bản sao vào localStorage của trình duyệt mỗi khi lưu.
        // Nếu lần lưu lên Firebase trước đó thất bại (vd ảnh làm dữ liệu vượt
        // quá giới hạn 1MB/tài liệu), bản mới nhất vẫn còn trên máy này và sẽ
        // được khôi phục + thử lưu lại ở lần tải trang kế tiếp, tránh mất dữ liệu.
        async function loadState() {
          let firestoreParsed = null;
          let firestoreOk = false;
          try {
            const res = await fetch(FIRESTORE_DOC_URL);
            if (res.ok) {
              const json = await res.json();
              const raw = json?.fields?.data?.stringValue;
              if (raw) {
                firestoreParsed = JSON.parse(raw);
                firestoreOk = true;
              }
            } else if (res.status !== 404) {
              console.error("Firestore load lỗi", res.status);
            }
          } catch (e) {
            console.error("Firestore load lỗi", e);
          }

          let localParsed = null;
          try {
            const raw = localStorage.getItem(LOCAL_BACKUP_KEY);
            if (raw) localParsed = JSON.parse(raw);
          } catch (e) {
            console.error("Đọc bản sao lưu cục bộ lỗi", e);
          }

          const firestoreSavedAt = firestoreParsed?.savedAt || 0;
          const localSavedAt = localParsed?.savedAt || 0;
          const useLocal = localParsed && localSavedAt > firestoreSavedAt;
          const chosen = useLocal
            ? localParsed
            : firestoreParsed || localParsed;

          if (chosen) {
            applyParsedState(chosen);
            ensureDayTasks();
            if (useLocal) {
              if (firestoreOk) {
                showToast(
                  "Đã khôi phục bản lưu mới hơn từ máy này (lần lưu Firebase trước bị lỗi)",
                );
              }
              scheduleAutoExport(); // thử lưu lại bản khôi phục lên Firebase
            }
          } else if (!firestoreOk) {
            showToast("Không tải được dữ liệu từ Firebase");
          }
        }

        let pendingSync = false; // true nếu có thay đổi chưa đồng bộ được lên Firebase (do mất mạng/lỗi)

        function scheduleAutoExport() {
          state.savedAt = Date.now();
          try {
            localStorage.setItem(LOCAL_BACKUP_KEY, JSON.stringify(state));
          } catch (e) {
            console.error("Lưu bản sao cục bộ lỗi", e);
          }
          clearTimeout(autoSaveTimer);
          autoSaveTimer = setTimeout(() => syncToFirebase(), 300);
        }

        async function syncToFirebase(silent) {
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            if (!pendingSync && !silent)
              showToast(
                "Không có mạng — đã lưu tạm trên máy, sẽ tự đồng bộ khi có mạng lại",
              );
            pendingSync = true;
            return;
          }
          try {
            const body = {
              fields: { data: { stringValue: JSON.stringify(state) } },
            };
            const res = await fetch(
              FIRESTORE_DOC_URL + "?updateMask.fieldPaths=data",
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              },
            );
            if (!res.ok) {
              console.error("Firestore save lỗi", res.status, await res.text());
              if (!pendingSync && !silent)
                showToast("Lưu Firebase thất bại, đã lưu tạm trên máy này");
              pendingSync = true;
            } else {
              pendingSync = false;
            }
          } catch (e) {
            console.error("Firestore save lỗi", e);
            if (!pendingSync && !silent)
              showToast(
                "Không có mạng — đã lưu tạm trên máy, sẽ tự đồng bộ khi có mạng lại",
              );
            pendingSync = true;
          }
        }

        // Khi có mạng trở lại, tự thử đồng bộ bản lưu tạm (nếu có) lên Firebase.
        window.addEventListener("online", () => {
          if (pendingSync) {
            showToast("Đã có mạng, đang đồng bộ lại lên Firebase...");
            syncToFirebase();
          }
        });

        // ---------- manual JSON file export/import (real downloadable .json) ----------
        function exportJsonFile(silent) {
          try {
            const blob = new Blob([JSON.stringify(state, null, 2)], {
              type: "application/json",
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = FILE_NAME;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            if (!silent) showToast("Đã xuất file " + FILE_NAME);
          } catch (e) {
            console.error("Export thất bại", e);
          }
        }

        function importJsonFile(file) {
          const reader = new FileReader();
          reader.onload = () => {
            try {
              const parsed = JSON.parse(reader.result);
              applyParsedState(parsed);
              ensureDayTasks();
              render();
              showToast("Đã nhập dữ liệu từ file");
              scheduleAutoExport();
            } catch (e) {
              showToast("File JSON không hợp lệ");
            }
          };
          reader.readAsText(file);
        }

        let toastTimer = null;
        function showToast(msg) {
          let el = document.getElementById("toast-el");
          if (!el) {
            el = document.createElement("div");
            el.id = "toast-el";
            el.setAttribute("role", "status");
            el.setAttribute("aria-live", "polite");
            el.setAttribute("aria-atomic", "true");
            el.style.position = "fixed";
            el.style.bottom = "16px";
            el.style.left = "50%";
            el.style.transform = "translateX(-50%)";
            el.style.background = "#3a3a3c";
            el.style.color = "#fff";
            el.style.padding = "8px 14px";
            el.style.borderRadius = "8px";
            el.style.fontSize = "12px";
            el.style.zIndex = "9999";
            document.body.appendChild(el);
          }
          el.textContent = msg;
          el.style.display = "block";
          clearTimeout(toastTimer);
          toastTimer = setTimeout(() => {
            el.style.display = "none";
          }, 2000);
        }

        // ---------- Voice input (Web Speech API) ----------
        const SpeechRecognitionCtor =
          window.SpeechRecognition || window.webkitSpeechRecognition;
        let activeRecognition = null;

        function isSpeechSupported() {
          return !!SpeechRecognitionCtor;
        }

        // Bắt đầu ghi âm, khi có kết quả gọi onResult(transcript).
        // Nhấn lại nút khi đang ghi sẽ dừng ghi (không gọi onResult).
        function startVoiceCapture(button, onResult) {
          if (!SpeechRecognitionCtor) {
            showToast(
              "Trình duyệt không hỗ trợ nhận dạng giọng nói (hãy dùng Chrome trên Android/desktop).",
            );
            return;
          }
          if (activeRecognition) {
            activeRecognition.stop();
            return;
          }
          const rec = new SpeechRecognitionCtor();
          rec.lang = "vi-VN";
          rec.continuous = false;
          rec.interimResults = false;
          rec.maxAlternatives = 1;
          activeRecognition = rec;
          if (button) {
            button.classList.add("listening");
            button.textContent = "🔴";
          }
          showToast("Đang nghe... hãy nói tên việc cần tạo");
          rec.onresult = (e) => {
            const transcript = (e.results?.[0]?.[0]?.transcript || "").trim();
            if (transcript) onResult(transcript);
            else showToast("Không nghe rõ, thử lại nhé");
          };
          rec.onerror = (e) => {
            console.error("Speech recognition error", e);
            if (
              e.error === "not-allowed" ||
              e.error === "service-not-allowed"
            ) {
              showToast("Chưa được cấp quyền micro cho trang này");
            } else if (e.error === "no-speech") {
              showToast("Không nghe thấy gì, thử lại nhé");
            } else {
              showToast("Lỗi nhận dạng giọng nói: " + e.error);
            }
          };
          rec.onend = () => {
            if (button) {
              button.classList.remove("listening");
              button.textContent = "🎤";
            }
            activeRecognition = null;
          };
          try {
            rec.start();
          } catch (err) {
            console.error(err);
            activeRecognition = null;
            if (button) {
              button.classList.remove("listening");
              button.textContent = "🎤";
            }
          }
        }

        function startTicking() {
          clearInterval(tickInterval);
          tickInterval = setInterval(() => {
            if (rolloverIfNeeded()) {
              render();
              return;
            }
            renderCalendarOnly();
            renderMiniTimeline();
            renderWeeklyDashboardOnly();
          }, 30000);
          setInterval(renderCurrentDoingWidget, 1000);
        }

        // ---------- tree helpers ----------
        function ensureNodeFields(n) {
          if (n.status === undefined) n.status = "todo";
          if (n.startTime === undefined) n.startTime = null;
          if (n.endTime === undefined) n.endTime = null;
          if (n.runningEventId === undefined) n.runningEventId = null;
          n.kind = "task"; // Task và kiến thức dùng chung một loại node; nội dung là tuỳ chọn.
          if (n.note === undefined) n.note = ""; // nội dung HTML (văn bản + ảnh) của task
          if (n.dueDate === undefined) n.dueDate = ""; // hạn hoàn thành, yyyy-mm-dd
          if (!Array.isArray(n.children)) n.children = [];
          n.children.forEach(ensureNodeFields);
        }

        function isPinnedTodayTask(node) {
          return !!node && node === state.todayTask && node._pinned === true;
        }

        // Đảm bảo task cố định Hôm nay và vùng đệm Ngày mai luôn tồn tại.
        function ensureDayTasks() {
          if (!state.todayTask) {
            state.todayTask = newNode("Hôm nay");
            state.todayTask._pinned = true;
          } else {
            ensureNodeFields(state.todayTask);
            state.todayTask._pinned = true;
          }
          state.todayTask.text = "Hôm nay";
          state.todayTask.kind = "task";
          if (!state.tomorrowTask) {
            state.tomorrowTask = newNode("Ngày mai");
            state.tomorrowTask._pinned = true;
          } else {
            ensureNodeFields(state.tomorrowTask);
            state.tomorrowTask._pinned = true;
          }
          // rollover nếu qua ngày mới
          rolloverIfNeeded();
        }

        function rolloverIfNeeded() {
          const todayKey = dateKey(new Date());
          if (state.lastRolloverDate === todayKey) return false;

          if (state.lastRolloverDate && state.lastRolloverDate < todayKey) {
            // Ngày mai cũ → Hôm nay mới
            const oldTomorrow = state.tomorrowTask;
            const oldToday = state.todayTask;

            // Chỉ carry over các task CHƯA hoàn thành (đã done → xóa luôn)
            const carry = oldToday.children.filter((c) => c.status !== "done");
            carry.forEach((c) => {
              // reset trạng thái doing/pending về todo khi sang ngày mới
              if (c.status === "doing") stopDoingNode(c);
              oldTomorrow.children.push(c);
            });

            oldTomorrow.text = "Hôm nay";
            oldTomorrow._pinned = true;
            oldTomorrow.kind = "task";
            state.todayTask = oldTomorrow;

            const fresh = newNode("Ngày mai");
            fresh._pinned = true;
            state.tomorrowTask = fresh;
          }

          state.lastRolloverDate = todayKey;
          scheduleAutoExport();
          return true;
        }

        // Di chuyển 1 con từ Hôm nay → Ngày mai
        function moveTomorrow(childId) {
          const idx = state.todayTask.children.findIndex(
            (c) => c.id === childId,
          );
          if (idx === -1) return;
          const [node] = state.todayTask.children.splice(idx, 1);
          state.tomorrowTask.children.push(node);
          render();
          scheduleAutoExport();
        }

        function findNode(list, id) {
          for (const n of list) {
            if (n.id === id) return n;
            const f = findNode(n.children, id);
            if (f) return f;
          }
          return null;
        }
        function findParentList(list, id) {
          for (const n of list) {
            if (n.id === id) return list;
            const f = findParentList(n.children, id);
            if (f) return f;
          }
          return null;
        }
        function findParentNode(list, id, parent) {
          for (const n of list) {
            if (n.id === id) return parent || null;
            const f = findParentNode(n.children, id, n);
            if (f !== undefined) return f;
          }
          return undefined;
        }
        // ---------- helper: tìm kiếm xuyên suốt các danh sách gốc ----------
        function getAllRootLists() {
          const extras = [];
          if (state.todayTask) extras.push([state.todayTask]);
          if (state.tomorrowTask) extras.push([state.tomorrowTask]);
          return [state.tasks, ...extras];
        }
        function findNodeAny(id) {
          for (const list of getAllRootLists()) {
            const n = findNode(list, id);
            if (n) return n;
          }
          return null;
        }
        function findParentListAny(id) {
          for (const list of getAllRootLists()) {
            const f = findParentList(list, id);
            if (f) return f;
          }
          return null;
        }
        function findParentNodeAny(id) {
          for (const list of getAllRootLists()) {
            const p = findParentNode(list, id, null);
            if (p !== undefined) return p;
          }
          return undefined;
        }
        function removeNodeAny(id) {
          for (const list of getAllRootLists()) {
            const r = removeNode(list, id);
            if (r) return r;
          }
          return null;
        }

        function removeNode(list, id) {
          const idx = list.findIndex((n) => n.id === id);
          if (idx !== -1) {
            const [r] = list.splice(idx, 1);
            return r;
          }
          for (const n of list) {
            const r = removeNode(n.children, id);
            if (r) return r;
          }
          return null;
        }
        function isDescendant(node, targetId) {
          for (const c of node.children) {
            if (c.id === targetId) return true;
            if (isDescendant(c, targetId)) return true;
          }
          return false;
        }
        function countProgress(node) {
          if (!node.children.length) return null;
          let total = 0,
            done = 0;
          node.children.forEach((c) => {
            total++;
            if (c.status === "done") done++;
          });
          return { done, total };
        }
        // Node khớp tìm kiếm nếu bản thân nó hoặc bất kỳ con cháu nào chứa từ khoá.
        function nodeMatchesSearch(node, query) {
          const q = String(query || "")
            .trim()
            .toLowerCase();
          if (!q) return true;
          if (node.text.toLowerCase().includes(q)) return true;
          return node.children.some((c) => nodeMatchesSearch(c, q));
        }
        function newNode(text) {
          return {
            id: genId("t"),
            text: text.trim(),
            status: "todo",
            startTime: null,
            endTime: null,
            runningEventId: null,
            kind: "task", // "task" | "kienthuc"
            note: "", // nội dung HTML (văn bản + ảnh) cho việc dạng Kiến thức
            dueDate: "",
            children: [],
          };
        }
        function alphaInsert(list, node) {
          let i = 0;
          while (
            i < list.length &&
            list[i].text.localeCompare(node.text, "vi", {
              sensitivity: "base",
            }) <= 0
          )
            i++;
          list.splice(i, 0, node);
        }

        function addTopLevel(text, kind = "task") {
          if (!text.trim()) return;
          const parts = text
            .split(";")
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
          if (parts.length === 0) return;
          parts.forEach((p) => {
            const node = newNode(p);
            node.kind = kind === "kienthuc" ? "kienthuc" : "task";
            alphaInsert(state.tasks, node);
          });
          render();
          scheduleAutoExport();
        }
        function addChild(parentId, text) {
          if (!text.trim()) return;
          const parent = findNodeAny(parentId);
          if (!parent) return;
          const parts = text
            .split(";")
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
          if (parts.length === 0) return;
          const existingTexts = new Set(
            parent.children.map((c) => c.text.trim().toLowerCase()),
          );
          const seen = new Set();
          const newParts = parts.filter((p) => {
            const key = p.toLowerCase();
            if (existingTexts.has(key) || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          if (newParts.length === 0) return;
          newParts.forEach((p) => {
            const child = newNode(p);
            if (parent.kind === "kienthuc") child.kind = "kienthuc";
            alphaInsert(parent.children, child);
          });
          state.collapsed[parentId] = false;
          render();
          scheduleAutoExport();
        }
        function editText(id, newText) {
          const n = findNodeAny(id);
          if (!n || !newText.trim()) {
            render();
            return;
          }
          if (isPinnedTodayTask(n)) {
            render();
            return;
          }
          n.text = newText.trim();
          render();
          scheduleAutoExport();
        }
        function collectIdsDeep(node, acc) {
          acc.push(node.id);
          node.children.forEach((c) => collectIdsDeep(c, acc));
          return acc;
        }
        function deleteNode(id) {
          const target = findNodeAny(id);
          if (isPinnedTodayTask(target)) {
            showToast("Task Hôm nay là cố định và không thể xoá");
            return;
          }
          const parent = findParentNodeAny(id);
          const removed = removeNodeAny(id);
          if (!removed) return;
          const idsToRemove = collectIdsDeep(removed, []);
          const idSet = new Set(idsToRemove);
          // Xoá luôn các sự kiện (timeline/đồng hồ) gắn với task này và các task con
          state.events = state.events.filter((e) => !idSet.has(e.taskId));
          // Xoá luôn khỏi Lịch sử hoàn thành
          if (state.completedArchive) {
            Object.keys(state.completedArchive).forEach((dk) => {
              state.completedArchive[dk] = state.completedArchive[dk].filter(
                (it) => !idSet.has(it.taskId),
              );
              if (state.completedArchive[dk].length === 0)
                delete state.completedArchive[dk];
            });
          }
          idsToRemove.forEach((rid) => {
            delete state.collapsed[rid];
            delete state.focusMode[rid];
          });

          if (!state.trash) state.trash = [];
          state.trash.unshift({
            id: genId("trash"),
            node: removed,
            parentId: parent ? parent.id : null,
            deletedAt: Date.now(),
          });
          if (state.trash.length > 50) state.trash.length = 50; // giới hạn thùng rác

          render();
          scheduleAutoExport();
          showToast('Đã chuyển vào thùng rác: "' + removed.text + '"');
        }
        function restoreFromTrash(trashId) {
          const idx = (state.trash || []).findIndex((t) => t.id === trashId);
          if (idx === -1) return;
          const entry = state.trash[idx];
          state.trash.splice(idx, 1);
          ensureNodeFields(entry.node);
          let targetList = state.tasks;
          if (entry.parentId) {
            const parent = findNodeAny(entry.parentId);
            if (parent) targetList = parent.children;
          }
          alphaInsert(targetList, entry.node);
          render();
          scheduleAutoExport();
          showToast('Đã khôi phục: "' + entry.node.text + '"');
        }
        function permanentlyDeleteTrashItem(trashId) {
          state.trash = (state.trash || []).filter((t) => t.id !== trashId);
          render();
          scheduleAutoExport();
        }
        function emptyTrash() {
          if (!state.trash || !state.trash.length) return;
          state.trash = [];
          render();
          scheduleAutoExport();
          showToast("Đã dọn sạch thùng rác");
        }
        function formatTrashTime(ts) {
          const d = new Date(ts);
          return `${dateKey(d)} ${fmtTime(d)}`;
        }
        function toggleCollapse(id) {
          state.collapsed[id] = !state.collapsed[id];
          render();
        }

        function toggleFocusMode(id, checked) {
          const n = findNodeAny(id);
          if (!n) return;
          state.focusMode[id] = checked;
          if (checked) {
            const next = n.children.find(
              (c) => c.status !== "done" && c.status !== "pending",
            );
            if (next && next.status !== "doing") {
              setDoing(next.id);
              return; // setDoing đã tự render + lưu
            }
          }
          render();
          scheduleAutoExport();
        }

        function fmtTime(d) {
          return d.toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          });
        }
        function dateKey(d) {
          const y = d.getFullYear(),
            m = String(d.getMonth() + 1).padStart(2, "0"),
            day = String(d.getDate()).padStart(2, "0");
          return `${y}-${m}-${day}`;
        }

        function findCurrentDoingNode() {
          for (const list of getAllRootLists()) {
            const found = (function search(arr) {
              for (const n of arr) {
                if (n.status === "doing") return n;
                const f = search(n.children);
                if (f) return f;
              }
              return null;
            })(list);
            if (found) return found;
          }
          return null;
        }
        function stopDoingNode(n) {
          if (!n || n.status !== "doing") return;
          if (n.runningEventId) {
            const ev = state.events.find((e) => e.id === n.runningEventId);
            if (ev) {
              ev.end = new Date().toISOString();
              ev.incomplete = true;
            }
            n.runningEventId = null;
          }
          n.status = "todo";
          n.startTime = null;
        }

        function setDoing(id) {
          const n = findNodeAny(id);
          if (!n) return;
          if (n.status === "doing") {
            stopDoingNode(n);
          } else {
            // chỉ cho phép 1 việc Doing tại 1 thời điểm: tự bỏ Doing việc khác
            const current = findCurrentDoingNode();
            if (current && current.id !== n.id) {
              stopDoingNode(current);
            }
            const now = new Date();
            n.status = "doing";
            n.startTime = now.toISOString();
            const ev = {
              id: genId("e"),
              taskId: n.id,
              text: n.text,
              date: dateKey(now),
              start: now.toISOString(),
              end: null,
              incomplete: false,
            };
            state.events.push(ev);
            n.runningEventId = ev.id;
          }
          render();
          scheduleAutoExport();
        }

        // ---------- Ý tưởng: click vào là nhảy thẳng vào Doing ----------
        function addIdea(text) {
          if (!text || !text.trim()) return;
          if (!state.ideas) state.ideas = [];
          const parts = text
            .split(",")
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
          parts.forEach((p) => {
            state.ideas.push({ id: genId("idea"), text: p });
          });
          render();
          scheduleAutoExport();
        }
        function deleteIdea(id) {
          state.ideas = (state.ideas || []).filter((i) => i.id !== id);
          render();
          scheduleAutoExport();
        }
        // Biến 1 ý tưởng thành task mới và đưa thẳng vào trạng thái Doing
        // (tự dừng việc Doing hiện tại nếu có, giống hệt logic setDoing).
        function promoteIdeaToDoing(id) {
          const idea = (state.ideas || []).find((i) => i.id === id);
          if (!idea) return;
          state.ideas = state.ideas.filter((i) => i.id !== id);

          const node = newNode(idea.text);
          alphaInsert(state.tasks, node);

          const current = findCurrentDoingNode();
          if (current && current.id !== node.id) {
            stopDoingNode(current);
          }
          const now = new Date();
          node.status = "doing";
          node.startTime = now.toISOString();
          const ev = {
            id: genId("e"),
            taskId: node.id,
            text: node.text,
            date: dateKey(now),
            start: now.toISOString(),
            end: null,
            incomplete: false,
          };
          state.events.push(ev);
          node.runningEventId = ev.id;

          render();
          scheduleAutoExport();
          showToast('Đã bắt đầu Doing: "' + node.text + '"');
        }
        // Biến ý tưởng thành 1 mục Kiến thức (không set Doing, không tính giờ)
        function promoteIdeaToKnowledge(id) {
          const idea = (state.ideas || []).find((i) => i.id === id);
          if (!idea) return;
          state.ideas = state.ideas.filter((i) => i.id !== id);

          const node = newNode(idea.text);
          node.kind = "kienthuc";
          alphaInsert(state.tasks, node);

          render();
          scheduleAutoExport();
          showToast('Đã thêm vào Kiến thức: "' + node.text + '"');
        }

        // ---------- Âm nhạc: thêm từ link YouTube, tự lấy tiêu đề ----------
        function extractYouTubeId(url) {
          const s = String(url || "").trim();
          const patterns = [
            /(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
          ];
          for (const re of patterns) {
            const m = s.match(re);
            if (m) return m[1];
          }
          return null;
        }
        function musicThumbUrl(videoId) {
          return `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`;
        }
        function musicCategoryName(categoryId) {
          if (!categoryId) return "Chưa phân loại";
          const category = (state.musicCategories || []).find(
            (item) => item.id === categoryId,
          );
          return category ? category.name : "Chưa phân loại";
        }
        function musicCategoryOptions(selectedId) {
          let html = `<option value="">Chưa phân loại</option>`;
          (state.musicCategories || []).forEach((category) => {
            html += `<option value="${escapeHtml(category.id)}" ${category.id === selectedId ? "selected" : ""}>${escapeHtml(category.name)}</option>`;
          });
          return html;
        }
        function addMusicCategory(rawName) {
          const name = String(rawName || "").trim().replace(/\s+/g, " ");
          if (!name) return;
          if (!state.musicCategories) state.musicCategories = [];
          if (
            state.musicCategories.some(
              (category) => category.name.toLocaleLowerCase("vi") === name.toLocaleLowerCase("vi"),
            )
          ) {
            showToast("Danh mục này đã tồn tại");
            return;
          }
          const category = { id: genId("mc"), name };
          state.musicCategories.push(category);
          activeMusicCategoryId = category.id;
          render();
          scheduleAutoExport();
        }
        function deleteMusicCategory(id) {
          const category = (state.musicCategories || []).find(
            (item) => item.id === id,
          );
          if (!category) return;
          (state.music || []).forEach((item) => {
            if (item.categoryId === id) item.categoryId = null;
          });
          state.musicCategories = state.musicCategories.filter(
            (item) => item.id !== id,
          );
          if (activeMusicCategoryId === id) activeMusicCategoryId = "all";
          render();
          scheduleAutoExport();
          showToast(`Đã xóa danh mục “${category.name}”; các bài được chuyển về Chưa phân loại`);
        }
        function setMusicCategory(id, categoryId) {
          const item = (state.music || []).find((music) => music.id === id);
          if (!item) return;
          item.categoryId = (state.musicCategories || []).some(
            (category) => category.id === categoryId,
          )
            ? categoryId
            : null;
          render();
          scheduleAutoExport();
        }
        function renameMusicItem(id) {
          const item = (state.music || []).find((music) => music.id === id);
          if (!item) return;
          const nextTitle = window.prompt("Sửa tiêu đề bài nhạc", item.title || "");
          if (nextTitle === null) return;
          const title = nextTitle.trim();
          if (!title) {
            showToast("Tiêu đề không được để trống");
            return;
          }
          item.title = title;
          render();
          scheduleAutoExport();
        }
        function musicMatchesActiveCategory(item) {
          if (activeMusicCategoryId === "all") return true;
          if (activeMusicCategoryId === "uncategorized") return !item.categoryId;
          return item.categoryId === activeMusicCategoryId;
        }
        function filteredSortedMusicList() {
          return sortedMusicList().filter(musicMatchesActiveCategory);
        }
        async function addMusicByUrl(rawUrl, categoryId) {
          const url = String(rawUrl || "").trim();
          if (!url) return;
          const videoId = extractYouTubeId(url);
          if (!videoId) {
            showToast("Không nhận ra link YouTube, kiểm tra lại nhé");
            return;
          }
          if (!state.music) state.music = [];
          if (state.music.some((m) => m.videoId === videoId)) {
            showToast("Bài này đã có trong danh sách rồi");
            return;
          }
          const item = {
            id: genId("mu"),
            url,
            videoId,
            title: "Đang tải tiêu đề...",
            categoryId: (state.musicCategories || []).some(
              (category) => category.id === categoryId,
            )
              ? categoryId
              : null,
          };
          state.music.push(item);
          render();
          try {
            const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
              `https://www.youtube.com/watch?v=${videoId}`,
            )}&format=json`;
            const res = await fetch(oembedUrl);
            if (res.ok) {
              const data = await res.json();
              if (item.title === "Đang tải tiêu đề...") {
                item.title = data.title || "(Không có tiêu đề)";
              }
            } else {
              if (item.title === "Đang tải tiêu đề...") {
                item.title = "(Không lấy được tiêu đề)";
              }
            }
          } catch (e) {
            console.error("Lấy tiêu đề YouTube lỗi", e);
            if (item.title === "Đang tải tiêu đề...") {
              item.title = "(Không lấy được tiêu đề)";
            }
          }
          render();
          scheduleAutoExport();
        }
        function sortedMusicList() {
          return [...(state.music || [])].sort((a, b) =>
            a.title.localeCompare(b.title, "vi", { sensitivity: "base" }),
          );
        }
        function deleteMusicItem(id) {
          if (nowPlayingMusicId === id) {
            stopMusicPlayback();
          }
          state.music = (state.music || []).filter((m) => m.id !== id);
          render();
          scheduleAutoExport();
        }

        // ---------- YouTube IFrame Player API ----------
        // Trình phát nhạc sống ở #music-player-bar — nằm NGOÀI #app, nên khi
        // #app render() lại (thêm/sửa task...) nhạc vẫn không bị gián đoạn.
        let ytApiReady = false;
        const ytApiWaitQueue = [];
        function ensureYouTubeApi(cb) {
          if (ytApiReady && window.YT && window.YT.Player) {
            cb();
            return;
          }
          ytApiWaitQueue.push(cb);
          if (window.__ytApiLoading) return;
          window.__ytApiLoading = true;
          window.onYouTubeIframeAPIReady = function () {
            ytApiReady = true;
            ytApiWaitQueue.forEach((fn) => fn());
            ytApiWaitQueue.length = 0;
          };
          const tag = document.createElement("script");
          tag.src = "https://www.youtube.com/iframe_api";
          document.head.appendChild(tag);
        }

        function updateMusicBarUI() {
          const bar = document.getElementById("music-player-bar");
          if (!bar) return;
          const item = (state.music || []).find(
            (m) => m.id === nowPlayingMusicId,
          );
          if (!item) {
            bar.style.display = "none";
            return;
          }
          bar.style.display = "flex";
          bar.classList.toggle("is-expanded", musicPlayerExpanded);
          const titleEl = document.getElementById("music-bar-title");
          if (titleEl) titleEl.textContent = item.title;
          const playPauseBtn = document.getElementById("music-bar-playpause");
          if (playPauseBtn) playPauseBtn.textContent = musicIsPaused ? "▶" : "⏸";
          const expandBtn = document.getElementById("music-bar-expand");
          if (expandBtn) {
            expandBtn.textContent = musicPlayerExpanded ? "↙" : "⛶";
            expandBtn.title = musicPlayerExpanded ? "Thu nhỏ video" : "Phóng to video";
            expandBtn.setAttribute(
              "aria-label",
              musicPlayerExpanded ? "Thu nhỏ video đang phát" : "Phóng to video đang phát",
            );
            expandBtn.setAttribute("aria-pressed", String(musicPlayerExpanded));
          }
        }

        function toggleMusicPlayerExpanded() {
          if (!nowPlayingMusicId) return;
          musicPlayerExpanded = !musicPlayerExpanded;
          updateMusicBarUI();
        }

        function playMusicById(id) {
          const item = (state.music || []).find((m) => m.id === id);
          if (!item) return;
          nowPlayingMusicId = id;
          musicIsPaused = false;
          updateMusicBarUI();
          ensureYouTubeApi(() => {
            const slot = document.getElementById("music-player-slot");
            if (!slot) return;
            if (ytPlayer && typeof ytPlayer.loadVideoById === "function") {
              ytPlayer.loadVideoById(item.videoId);
            } else {
              ytPlayer = new YT.Player(slot, {
                height: "68",
                width: "120",
                videoId: item.videoId,
                playerVars: { autoplay: 1 },
                events: {
                  onReady: (e) => {
                    try {
                      e.target.playVideo();
                    } catch (err) {}
                  },
                  onStateChange: handleYtStateChange,
                },
              });
            }
          });
          render();
        }
        function handleYtStateChange(e) {
          if (!window.YT) return;
          if (e.data === YT.PlayerState.ENDED) {
            playAdjacentTrack(1);
          } else if (e.data === YT.PlayerState.PLAYING) {
            musicIsPaused = false;
            updateMusicBarUI();
          } else if (e.data === YT.PlayerState.PAUSED) {
            musicIsPaused = true;
            updateMusicBarUI();
          }
        }
        function stopMusicPlayback() {
          if (ytPlayer) {
            try {
              ytPlayer.destroy();
            } catch (e) {}
            ytPlayer = null;
          }
          nowPlayingMusicId = null;
          musicIsPaused = false;
          musicPlayerExpanded = false;
          updateMusicBarUI();
        }
        function toggleMusicPlayPause() {
          if (!ytPlayer) return;
          try {
            if (musicIsPaused) ytPlayer.playVideo();
            else ytPlayer.pauseVideo();
          } catch (e) {}
        }
        function playAdjacentTrack(delta) {
          const sorted = sortedMusicList();
          if (!sorted.length) return;
          const idx = sorted.findIndex((m) => m.id === nowPlayingMusicId);
          const nextIdx =
            idx === -1 ? 0 : (idx + delta + sorted.length) % sorted.length;
          playMusicById(sorted[nextIdx].id);
        }
        // Bấm vào 1 dòng trong danh sách: đang phát bài đó thì dừng, chưa thì phát.
        function toggleMusicPlayer(id) {
          if (nowPlayingMusicId === id) {
            stopMusicPlayback();
            render();
            return;
          }
          playMusicById(id);
        }

        function toggleNodeKind(id) {
          const n = findNodeAny(id);
          if (!n) return;
          n.kind = n.kind === "kienthuc" ? "task" : "kienthuc";
          // Kiến thức thì không cần trạng thái Doing/Pending nữa
          if (n.kind === "kienthuc" && n.status === "doing") {
            stopDoingNode(n);
          }
          if (n.kind === "kienthuc" && n.status === "pending") {
            n.status = "todo";
          }
          render();
          scheduleAutoExport();
        }

        // Cho phép HTML do người dùng chèn, nhưng chặn mã có thể chạy trong trang.
        // Vẫn giữ lại các định dạng phổ biến: tiêu đề, bảng, ảnh, link, blockquote, pre...
        function sanitizeNoteHtml(html) {
          const box = document.createElement("div");
          box.innerHTML = String(html || "");
          box
            .querySelectorAll(
              "script, style, object, embed, base, form, input, button, textarea, frame, frameset, iframe",
            )
            .forEach((el) => el.remove());
          box.querySelectorAll("*").forEach((el) => {
            Array.from(el.attributes).forEach((attr) => {
              const name = attr.name.toLowerCase();
              const value = String(attr.value || "").trim();
              if (
                name.startsWith("on") ||
                ((name === "href" || name === "src" || name === "xlink:href") &&
                  /^javascript:/i.test(value))
              ) {
                el.removeAttribute(attr.name);
              }
            });
          });
          return box.innerHTML;
        }

        function noteContentInfo(html) {
          const source = String(html || "").trim();
          if (!source) return null;
          const text = source
            .replace(/<br\s*\/?>(\s*)/gi, " ")
            .replace(/<[^>]*>/g, " ")
            .replace(/&nbsp;/gi, " ")
            .replace(/&amp;/gi, "&")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/&quot;/gi, '"')
            .replace(/\s+/g, " ")
            .trim();
          const hasEmbeddedContent = /<(img|table|audio|video)\b/i.test(source);
          if (!text && !hasEmbeddedContent) return null;
          let bytes = 0;
          try {
            bytes = new TextEncoder().encode(source).length;
          } catch (e) {
            bytes = unescape(encodeURIComponent(source)).length;
          }
          return { bytes, characters: Array.from(text).length };
        }

        function formatNoteSize(bytes) {
          if (bytes < 1024) return `${bytes} B`;
          return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
        }

        function noteContentLabel(info) {
          if (!info) return "";
          const characterLabel = info.characters
            ? ` · ${info.characters} ký tự`
            : " · có tệp/ảnh";
          return `📝 Có nội dung · ${formatNoteSize(info.bytes)}${characterLabel}`;
        }

        function updateNoteContentInfo(id) {
          const node = findNodeAny(id);
          const info = node ? noteContentInfo(node.note) : null;
          const label = noteContentLabel(info);
          document
            .querySelectorAll(`[data-note-info-for="${id}"]`)
            .forEach((el) => {
              el.textContent = label;
              el.title = label || "Chưa có nội dung";
              el.classList.toggle("is-empty", !info);
            });
        }

        // Lưu nội dung ghi chú (HTML: văn bản định dạng + ảnh) của một task.
        // Không gọi render() để tránh làm mất con trỏ / nội dung đang gõ dở.
        function saveNodeNote(id, html) {
          const n = findNodeAny(id);
          if (!n) return;
          n.note = sanitizeNoteHtml(html);
          updateNoteContentInfo(id);
          scheduleAutoExport();
        }

        function getNoteElements(id) {
          return {
            editor: document.querySelector(`[data-note-editor="${id}"]`),
            source: document.querySelector(`[data-note-source="${id}"]`),
            sourceButton: document.querySelector(
              `[data-note-action="toggle-source"][data-id="${id}"]`,
            ),
          };
        }

        // Các input native (màu/cỡ chữ) có thể làm mất focus; lưu lại vùng đang chọn
        // để định dạng vẫn được áp dụng đúng đoạn văn bản người dùng bôi đen.
        const noteSelectionRanges = new Map();

        function rememberNoteSelection(id, editor) {
          const selection = window.getSelection && window.getSelection();
          if (!selection || !selection.rangeCount) return;
          const range = selection.getRangeAt(0);
          if (editor && editor.contains(range.commonAncestorContainer)) {
            noteSelectionRanges.set(id, range.cloneRange());
          }
        }

        function restoreNoteSelection(id, editor) {
          const range = noteSelectionRanges.get(id);
          if (!range || !editor) return;
          try {
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          } catch (e) {
            noteSelectionRanges.delete(id);
          }
        }

        function applyNoteCommand(id, cmd, value) {
          const { editor, source } = getNoteElements(id);
          if (!editor) return;
          if (source && source.style.display !== "none") {
            showToast("Hãy chuyển khỏi chế độ HTML để dùng công cụ định dạng");
            return;
          }
          restoreNoteSelection(id, editor);
          editor.focus();
          try {
            if (cmd.startsWith("formatBlock:")) {
              document.execCommand("formatBlock", false, cmd.split(":")[1]);
            } else {
              document.execCommand(cmd, false, value || null);
            }
          } catch (e) {}
          rememberNoteSelection(id, editor);
          saveNodeNote(id, editor.innerHTML);
        }

        function insertHtmlIntoNote(id, html) {
          const { editor, source } = getNoteElements(id);
          if (!editor || !source) return;
          if (source.style.display !== "none") {
            const start = Number.isInteger(source.selectionStart)
              ? source.selectionStart
              : source.value.length;
            const end = Number.isInteger(source.selectionEnd)
              ? source.selectionEnd
              : start;
            source.setRangeText(html, start, end, "end");
            source.focus();
            saveNodeNote(id, source.value);
            return;
          }
          editor.focus();
          try {
            document.execCommand("insertHTML", false, html);
          } catch (e) {
            editor.insertAdjacentHTML("beforeend", html);
          }
          saveNodeNote(id, editor.innerHTML);
        }

        function toggleNoteSource(id) {
          const { editor, source, sourceButton } = getNoteElements(id);
          if (!editor || !source) return;
          const opening = source.style.display === "none";
          if (opening) {
            source.value = editor.innerHTML;
            editor.style.display = "none";
            source.style.display = "block";
            source.focus();
          } else {
            const safeHtml = sanitizeNoteHtml(source.value);
            editor.innerHTML = safeHtml;
            source.style.display = "none";
            editor.style.display = "block";
            editor.focus();
            saveNodeNote(id, safeHtml);
          }
          if (sourceButton) {
            sourceButton.classList.toggle("active", opening);
            sourceButton.setAttribute("aria-pressed", String(opening));
          }
        }

        function isAllowedNoteUrl(value, allowDataImage) {
          try {
            const url = new URL(value, window.location.href);
            return (
              url.protocol === "https:" ||
              url.protocol === "http:" ||
              (allowDataImage && /^data:image\//i.test(value))
            );
          } catch (e) {
            return false;
          }
        }

        function escapeNoteAttribute(value) {
          return String(value)
            .replace(/&/g, "&amp;")
            .replace(/"/g, "&quot;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
        }

        function insertNoteLink(id) {
          const url = window.prompt("Dán liên kết (https://...)");
          if (!url) return;
          if (!isAllowedNoteUrl(url, false)) {
            showToast("Liên kết cần bắt đầu bằng http:// hoặc https://");
            return;
          }
          const safeUrl = escapeNoteAttribute(url);
          const { editor, source } = getNoteElements(id);
          if (source && source.style.display !== "none") {
            insertHtmlIntoNote(id, `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`);
            return;
          }
          if (!editor) return;
          editor.focus();
          const selected = window.getSelection && window.getSelection().toString();
          if (!selected) {
            insertHtmlIntoNote(id, `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`);
            return;
          }
          try {
            document.execCommand("createLink", false, url);
          } catch (e) {
            insertHtmlIntoNote(id, `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`);
            return;
          }
          editor.querySelectorAll("a").forEach((link) => {
            link.target = "_blank";
            link.rel = "noopener noreferrer";
          });
          saveNodeNote(id, editor.innerHTML);
        }

        function insertNoteImageUrl(id) {
          const url = window.prompt("Dán URL ảnh (https://...)");
          if (!url) return;
          if (!isAllowedNoteUrl(url, true)) {
            showToast("URL ảnh cần dùng http://, https:// hoặc data:image/");
            return;
          }
          const safeUrl = escapeNoteAttribute(url);
          insertHtmlIntoNote(
            id,
            `<img src="${safeUrl}" alt="Ảnh trong ghi chú" loading="lazy" />`,
          );
        }

        function insertNoteTable(id) {
          insertHtmlIntoNote(
            id,
            '<table><thead><tr><th>Tiêu đề 1</th><th>Tiêu đề 2</th></tr></thead><tbody><tr><td>Nội dung</td><td>Nội dung</td></tr><tr><td>Nội dung</td><td>Nội dung</td></tr></tbody></table><p><br></p>',
          );
        }

        // Nén ảnh (resize + giảm chất lượng JPEG) trước khi nhúng dạng base64,
        // để tránh làm dữ liệu vượt giới hạn 1MB/tài liệu của Firestore.
        function compressImageFile(file, maxDim, quality) {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(reader.error);
            reader.onload = () => {
              const img = new Image();
              img.onerror = () => reject(new Error("Không đọc được ảnh"));
              img.onload = () => {
                let width = img.naturalWidth || img.width;
                let height = img.naturalHeight || img.height;
                if (width > maxDim || height > maxDim) {
                  if (width >= height) {
                    height = Math.round((height * maxDim) / width);
                    width = maxDim;
                  } else {
                    width = Math.round((width * maxDim) / height);
                    height = maxDim;
                  }
                }
                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext("2d");
                ctx.drawImage(img, 0, 0, width, height);
                try {
                  resolve(canvas.toDataURL("image/jpeg", quality));
                } catch (e) {
                  reject(e);
                }
              };
              img.src = String(reader.result);
            };
            reader.readAsDataURL(file);
          });
        }

        function setPending(id) {
          const n = findNodeAny(id);
          if (!n) return;
          if (n.status === "pending") {
            n.status = "todo";
          } else {
            if (n.status === "doing" && n.runningEventId) {
              const ev = state.events.find((e) => e.id === n.runningEventId);
              if (ev) {
                ev.end = new Date().toISOString();
                ev.incomplete = true;
              }
              n.runningEventId = null;
            }
            n.status = "pending";
            n.startTime = null;
            const parent = findParentNodeAny(id);
            if (parent) {
              const first = parent.children.find(
                (c) =>
                  c.id !== id && c.status !== "done" && c.status !== "pending",
              );
              if (first) {
                setDoing(first.id);
                return;
              }
            }
          }
          render();
          scheduleAutoExport();
        }

        // ---------- Lịch sử hoàn thành theo ngày ----------
        function addToCompletedArchive(node, completedAt) {
          if (!state.completedArchive) state.completedArchive = {};
          const dk = dateKey(completedAt);
          if (!state.completedArchive[dk]) state.completedArchive[dk] = [];
          state.completedArchive[dk].push({
            id: genId("arc"),
            taskId: node.id,
            text: node.text,
            startTime: node.startTime || completedAt.toISOString(),
            endTime: completedAt.toISOString(),
          });
        }
        // Định dạng "15:00 – 15:30 (30p)"; hỗ trợ cả dữ liệu cũ chỉ có 1 mốc giờ (.time)
        function formatArchiveItemLabel(item) {
          if (item.startTime && item.endTime) {
            const start = new Date(item.startTime);
            const end = new Date(item.endTime);
            let mins = Math.max(0, Math.round((end - start) / 60000));
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            const durLabel = h > 0 ? `${h}h${m > 0 ? m + "p" : ""}` : `${m}p`;
            return `${fmtTime(start)} – ${fmtTime(end)} (${durLabel})`;
          }
          return item.time || "";
        }
        function removeFromCompletedArchive(taskId, completedAt) {
          if (!state.completedArchive || !completedAt) return;
          const dk = dateKey(completedAt);
          if (!state.completedArchive[dk]) return;
          state.completedArchive[dk] = state.completedArchive[dk].filter(
            (it) => it.taskId !== taskId,
          );
          if (state.completedArchive[dk].length === 0)
            delete state.completedArchive[dk];
        }

        // Khi tất cả con trực tiếp đã hoàn thành, hoàn thành task cha và tiếp tục
        // kiểm tra các cấp phía trên. Task Hôm nay chỉ là nhóm cố định nên không
        // tự chuyển sang trạng thái hoàn thành.
        function completeFinishedParents(parent, completedAt) {
          let currentParent = parent;
          while (
            currentParent &&
            !currentParent._pinned &&
            currentParent.children.length > 0 &&
            currentParent.children.every((child) => child.status === "done")
          ) {
            if (currentParent.status !== "done") {
              currentParent.status = "done";
              currentParent.endTime = completedAt.toISOString();
              if (!currentParent.startTime)
                currentParent.startTime = currentParent.endTime;
              addToCompletedArchive(currentParent, completedAt);

              if (currentParent.runningEventId) {
                const event = state.events.find(
                  (item) => item.id === currentParent.runningEventId,
                );
                if (event) event.end = currentParent.endTime;
                currentParent.runningEventId = null;
              } else {
                state.events.push({
                  id: genId("e"),
                  taskId: currentParent.id,
                  text: currentParent.text,
                  date: dateKey(completedAt),
                  start: currentParent.startTime,
                  end: currentParent.endTime,
                  incomplete: false,
                });
              }
            }
            currentParent = findParentNodeAny(currentParent.id);
          }
        }
        function toggleArchiveDate(dk) {
          if (!state.collapsedArchive) state.collapsedArchive = {};
          state.collapsedArchive[dk] = !state.collapsedArchive[dk];
          render();
        }
        function deleteArchiveItem(dk, id) {
          if (!state.completedArchive || !state.completedArchive[dk]) return;
          state.completedArchive[dk] = state.completedArchive[dk].filter(
            (it) => it.id !== id,
          );
          if (state.completedArchive[dk].length === 0)
            delete state.completedArchive[dk];
          render();
          scheduleAutoExport();
        }
        function formatArchiveDateTitle(dk) {
          const [y, m, d] = dk.split("-");
          return `${d}/${m}/${y}`;
        }

        function setDone(id) {
          const n = findNodeAny(id);
          if (!n) return;
          if (n.status === "done") {
            removeFromCompletedArchive(
              n.id,
              n.endTime ? new Date(n.endTime) : null,
            );
            n.status = "todo";
            n.endTime = null;
            render();
            scheduleAutoExport();
            return;
          }
          const now = new Date();
          n.endTime = now.toISOString();
          if (!n.startTime) n.startTime = n.endTime;
          n.status = "done";
          addToCompletedArchive(n, now);
          if (n.runningEventId) {
            const ev = state.events.find((e) => e.id === n.runningEventId);
            if (ev) ev.end = now.toISOString();
            n.runningEventId = null;
          } else {
            state.events.push({
              id: genId("e"),
              taskId: n.id,
              text: n.text,
              date: dateKey(now),
              start: now.toISOString(),
              end: now.toISOString(),
              incomplete: false,
            });
          }
          const parent = findParentNodeAny(id);
          if (parent) {
            if (
              parent.children.length > 0 &&
              parent.children.every((child) => child.status === "done")
            ) {
              completeFinishedParents(parent, now);
            } else {
              // Tự động Doing task chưa xong ở trên cùng nhất.
              const first = parent.children.find(
                (c) =>
                  c.id !== id && c.status !== "done" && c.status !== "pending",
              );
              if (first) {
                setDoing(first.id);
                return;
              }
            }
          }
          render();
          scheduleAutoExport();
        }

        function escapeHtml(str) {
          const d = document.createElement("div");
          d.textContent = str;
          return d.innerHTML;
        }

        // ---------- ẩn/hiện từng mục lớn ----------
        function isSectionCollapsed(key) {
          return !!(state.collapsedSections || {})[key];
        }
        function toggleSection(key) {
          if (!state.collapsedSections) state.collapsedSections = {};
          state.collapsedSections[key] = !state.collapsedSections[key];
          render();
          scheduleAutoExport();
        }
        function toggleShowCompletedTasks() {
          state.showCompletedTasks = !state.showCompletedTasks;
          render();
          scheduleAutoExport();
        }

        // ---------- quản lý tiền ----------
        // Mô hình: mỗi tháng chỉ cần nhập Số dư (số dư cuối tháng) và Chi
        // (số âm nếu có chi tiêu phát sinh ngoài dự kiến). Thu được TỰ TÍNH:
        //   Thu(tháng) = (Số dư tháng này − Số dư tháng liền trước có dữ liệu) + Chi
        // Ví dụ: T7 dư 100tr, chi 0        => thu +0tr (tháng đầu tiên, chưa có mốc so sánh)
        //        T8 dư 200tr, chi -20tr    => thu = (200-100) + (-20) = +80tr
        function monthKeyOf(dateStr) {
          return String(dateStr).slice(0, 7); // "yyyy-mm-dd" -> "yyyy-mm"
        }
        function currentMonthKey() {
          return monthKeyOf(dateKey(new Date()));
        }
        function shiftMonthKey(mk, delta) {
          const [y, m] = mk.split("-").map(Number);
          const d = new Date(y, m - 1 + delta, 1);
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        }
        function formatMonthLabel(mk) {
          const [y, m] = mk.split("-");
          return `Tháng ${Number(m)}/${y}`;
        }
        function formatMoneyVND(n) {
          const sign = n < 0 ? "-" : "";
          return sign + Math.abs(Math.round(n)).toLocaleString("vi-VN") + "đ";
        }
        // Nhận số tiền linh hoạt: có hậu tố k/nghìn (x1000), tr/triệu (x1.000.000)
        // hoặc số đồng đầy đủ.
        function parseFlexibleAmount(raw) {
          let s = String(raw || "")
            .trim()
            .replace(/\./g, "")
            .replace(/,/g, ".");
          if (!s) return null;
          const trSuffix = /(tr|triệu|trieu|m)\s*$/i;
          const kSuffix = /(k|nghìn|nghin|ngàn|ngan)\s*$/i;
          const isTr = trSuffix.test(s);
          const isK = !isTr && kSuffix.test(s);
          s = s
            .replace(trSuffix, "")
            .replace(kSuffix, "")
            .replace(/\s*(vn[đd]|đ|d)\s*$/i, "");
          const num = Number(s);
          if (isNaN(num) || num < 0) return null;
          return Math.round(isTr ? num * 1000000 : isK ? num * 1000 : num);
        }
        // Giống parseFlexibleAmount nhưng cho phép số âm (dùng cho ô "Chi").
        function parseSignedFlexibleAmount(raw) {
          let s = String(raw || "").trim();
          if (!s) return 0;
          let neg = false;
          if (s.startsWith("-")) {
            neg = true;
            s = s.slice(1);
          } else if (s.startsWith("+")) {
            s = s.slice(1);
          }
          const amount = parseFlexibleAmount(s);
          if (amount === null) return null;
          return neg ? -amount : amount;
        }
        function ensureMoneyState() {
          if (!state.money || !state.money.entries) {
            state.money = { entries: (state.money && state.money.entries) || {} };
          }
        }
        function sortedMoneyMonthKeys() {
          ensureMoneyState();
          return Object.keys(state.money.entries).sort();
        }
        // Mốc tháng gần nhất TRƯỚC monthKey đã có dữ liệu (không nhất thiết liền kề).
        function prevMoneyEntryBefore(monthKey) {
          ensureMoneyState();
          const keys = sortedMoneyMonthKeys().filter((k) => k < monthKey);
          if (!keys.length) return null;
          return state.money.entries[keys[keys.length - 1]];
        }
        function computeThu(monthKey) {
          ensureMoneyState();
          const entry = state.money.entries[monthKey];
          if (!entry) return 0;
          const prev = prevMoneyEntryBefore(monthKey);
          const deltaBalance = prev ? entry.balance - prev.balance : 0;
          return deltaBalance + (entry.chi || 0);
        }
        function saveMoneyEntry(monthKey, balanceRaw, chiRaw) {
          const balance = parseFlexibleAmount(balanceRaw);
          if (balance === null) {
            showToast("Số dư không hợp lệ");
            return;
          }
          const chi = parseSignedFlexibleAmount(chiRaw);
          if (chi === null) {
            showToast("Số tiền chi không hợp lệ");
            return;
          }
          ensureMoneyState();
          state.money.entries[monthKey] = { balance, chi };
          render();
          scheduleAutoExport();
        }
        function deleteMoneyEntry(monthKey) {
          ensureMoneyState();
          delete state.money.entries[monthKey];
          render();
          scheduleAutoExport();
        }

        function renderMoneySectionHtml() {
          ensureMoneyState();
          const mk = moneyViewMonth;
          const entry = state.money.entries[mk];
          const thu = computeThu(mk);
          const monthKeys = sortedMoneyMonthKeys();

          let html = `<div class="money-widget">
      <div class="money-month-nav">
        <button type="button" class="money-month-btn" data-action="money-month-prev" aria-label="Xem tháng trước">‹</button>
        <span class="money-month-label">${formatMonthLabel(mk)}</span>
        <button type="button" class="money-month-btn" data-action="money-month-next" aria-label="Xem tháng sau">›</button>
      </div>
      <div class="money-row">
        <input type="text" id="money-balance-input" class="money-input" placeholder="Số dư cuối tháng, vd: 15tr" value="${entry ? entry.balance : ""}" />
        <input type="text" id="money-chi-input" class="money-input" placeholder="Chi, vd: -2tr (âm nếu có chi tiêu)" value="${entry ? entry.chi : ""}" />
        <button id="money-save-entry-btn" class="btn">Lưu</button>
      </div>
      <div class="money-hint">Thu được tự tính = (Số dư tháng này − Số dư tháng trước) + Chi. Vd: T7 dư 100tr, chi 0 ⇒ thu +0. T8 dư 200tr, chi -20tr ⇒ thu +80tr.</div>

      <div class="money-summary">
        <div class="money-summary-item"><span class="money-summary-label">Số dư</span><span class="money-summary-val">${entry ? formatMoneyVND(entry.balance) : "—"}</span></div>
        <div class="money-summary-item"><span class="money-summary-label">Chi</span><span class="money-summary-val ${entry && entry.chi < 0 ? "money-neg" : ""}">${entry ? formatMoneyVND(entry.chi) : "—"}</span></div>
        <div class="money-summary-item"><span class="money-summary-label">Thu (tự tính)</span><span class="money-summary-val ${thu >= 0 ? "money-pos" : "money-neg"}">${entry ? (thu >= 0 ? "+" : "") + formatMoneyVND(thu) : "—"}</span></div>
      </div>

      <div class="money-history-title">Lịch sử theo tháng</div>
      <div class="money-history-table-wrap"><table class="money-history-table">
        <thead><tr><th>Tháng</th><th>Số dư</th><th>Chi</th><th>Thu</th><th></th></tr></thead>
        <tbody>`;

          if (!monthKeys.length) {
            html += `<tr><td colspan="5" class="money-empty">Chưa có dữ liệu</td></tr>`;
          } else {
            monthKeys
              .slice()
              .reverse()
              .forEach((k) => {
                const e = state.money.entries[k];
                const t = computeThu(k);
                html += `<tr class="money-history-row ${k === mk ? "is-current" : ""}" data-action="money-select-month" data-month="${k}">
              <td>${formatMonthLabel(k)}</td>
              <td>${formatMoneyVND(e.balance)}</td>
              <td class="${e.chi < 0 ? "money-neg" : e.chi > 0 ? "money-pos" : ""}">${formatMoneyVND(e.chi)}</td>
              <td class="${t >= 0 ? "money-pos" : "money-neg"}">${t >= 0 ? "+" : ""}${formatMoneyVND(t)}</td>
              <td><button class="btn btn-del" data-action="del-money-entry" data-month="${k}">Xóa</button></td>
            </tr>`;
              });
          }

          html += `</tbody></table></div></div>`;
          return html;
        }

        function toggleWidgetCollapse(key, rerenderFn) {
          if (!state.collapsedSections) state.collapsedSections = {};
          state.collapsedSections[key] = !state.collapsedSections[key];
          rerenderFn();
          scheduleAutoExport();
        }
        function sectionHeaderHtml(icon, title, key, extraClass, rootKind) {
          const collapsed = isSectionCollapsed(key);
          return `<div class="section-title-row">
        <div class="section-title ${extraClass || ""}">${icon} ${title}</div>
        <div class="section-header-actions">
          ${rootKind ? `<button type="button" class="section-add-root-btn" data-action="toggle-root-add" data-kind="${rootKind}" aria-label="Thêm ${rootKind === "kienthuc" ? "kiến thức" : "task"} cấp 1" aria-expanded="${rootAddKind === rootKind}">＋</button>` : ""}
          <button type="button" class="section-toggle-btn" data-action="toggle-section" data-key="${key}" aria-expanded="${!collapsed}" aria-controls="section-body-${key}">${collapsed ? "Hiện ▸" : "Ẩn ▾"}</button>
        </div>
      </div>`;
        }
        function rootSectionKey(kind) {
          return kind === "kienthuc" ? "tasks-kienthuc" : "tasks-task";
        }
        function toggleRootAdd(kind) {
          rootAddKind = rootAddKind === kind ? null : kind;
          if (rootAddKind) {
            if (!state.collapsedSections) state.collapsedSections = {};
            state.collapsedSections[rootSectionKey(kind)] = false;
          }
          render();
          if (rootAddKind) {
            requestAnimationFrame(() =>
              document.getElementById("root-add-input")?.focus(),
            );
          }
        }
        function addRootFromPanel(kind, text) {
          if (!text || !text.trim()) return;
          rootAddKind = null;
          addTopLevel(text, kind);
        }
        function rootAddFormHtml(kind) {
          if (rootAddKind !== kind) return "";
          const label = kind === "kienthuc" ? "kiến thức" : "task";
          return `<div class="root-add-row">
      <input type="text" id="root-add-input" aria-label="Nhập ${label} cấp 1" placeholder="Nhập ${label} cấp 1 (ngăn cách bằng dấu chấm phẩy)" />
      <button type="button" class="btn btn-add" data-action="confirm-root-add" data-kind="${kind}">Thêm</button>
      <button type="button" class="root-add-cancel" data-action="toggle-root-add" data-kind="${kind}" aria-label="Đóng ô thêm ${label}">×</button>
    </div>`;
        }
        function activeTabMeta() {
          return APP_TABS.find((tab) => tab.id === activeTab) || APP_TABS[0];
        }
        function workspaceTabsHtml() {
          return `<aside class="workspace-tabs">
      <div class="workspace-brand"><span class="workspace-brand-mark">✓</span><span>TODOLIST<br>TREE</span></div>
      <nav class="workspace-tab-list" role="tablist" aria-label="Khu vực ứng dụng">
        ${APP_TABS.map(
          (tab) => `<button type="button" class="workspace-tab ${tab.id === activeTab ? "active" : ""}" id="tab-${tab.id}" role="tab" aria-selected="${tab.id === activeTab}" aria-controls="panel-${tab.id}" data-action="select-tab" data-tab="${tab.id}"><span class="workspace-tab-icon" aria-hidden="true">${tab.icon}</span><span>${tab.label}</span></button>`,
        ).join("")}
      </nav>
    </aside>`;
        }
        function tabPanelStart(tabId) {
          return `<section class="tab-panel ${activeTab === tabId ? "active" : ""}" id="panel-${tabId}" role="tabpanel" aria-labelledby="tab-${tabId}">`;
        }
        function setActiveTab(tabId) {
          if (!APP_TABS.some((tab) => tab.id === tabId) || tabId === activeTab)
            return;
          activeTab = tabId;
          try {
            localStorage.setItem("todolist_active_tab", activeTab);
          } catch (e) {}
          render();
          requestAnimationFrame(() =>
            document.getElementById(`tab-${activeTab}`)?.focus(),
          );
        }
        function parkWorkspaceWidgets() {
          const staging = document.getElementById("left-sidebar");
          if (!staging) return;
          [
            document.getElementById("current-doing-widget"),
            document.getElementById("mini-timeline-widget"),
            document.getElementById("pomodoro-widget"),
          ]
            .filter(Boolean)
            .forEach((widget) => staging.appendChild(widget));
        }
        function mountWorkspaceWidgets() {
          const staging = document.getElementById("left-sidebar");
          const current = document.getElementById("current-doing-widget");
          const mini = document.getElementById("mini-timeline-widget");
          const pomodoro = document.getElementById("pomodoro-widget");
          const dashboardSlot = document.getElementById("dashboard-widget-grid");
          const calendarSlot = document.getElementById("calendar-widget-slot");
          const todayPomodoroSlot = document.getElementById(
            "today-pomodoro-slot",
          );
          if (activeTab === "dashboard" && dashboardSlot) {
            [current, pomodoro].filter(Boolean).forEach((widget) => dashboardSlot.appendChild(widget));
            if (mini && staging) staging.appendChild(mini);
          } else if (activeTab === "tasks" && todayPomodoroSlot) {
            if (pomodoro) todayPomodoroSlot.appendChild(pomodoro);
            [current, mini].filter(Boolean).forEach((widget) => staging?.appendChild(widget));
          } else if (activeTab === "calendar" && calendarSlot) {
            if (mini) calendarSlot.appendChild(mini);
            [current, pomodoro].filter(Boolean).forEach((widget) => staging?.appendChild(widget));
          } else {
            [current, mini, pomodoro].filter(Boolean).forEach((widget) => staging?.appendChild(widget));
          }
        }

        // ---------- Dashboard tuần ----------
        function formatDashboardDuration(totalSeconds) {
          const minutes = Math.max(0, Math.round(totalSeconds / 60));
          const h = Math.floor(minutes / 60);
          const m = minutes % 60;
          if (h > 0) return `${h}h${m ? ` ${m}p` : ""}`;
          return `${m}p`;
        }
        function formatShortDate(dateStr) {
          const parts = String(dateStr || "").split("-");
          return parts.length === 3 ? `${parts[2]}/${parts[1]}` : "—";
        }
        function collectTaskNodes() {
          const nodes = [];
          const visit = (list) => {
            (list || []).forEach((node) => {
              if (!node._pinned && node.kind !== "kienthuc") nodes.push(node);
              visit(node.children);
            });
          };
          getAllRootLists().forEach(visit);
          return nodes;
        }
        function getWeeklyDashboardData() {
          const days = getWeekDates(0);
          const start = new Date(days[0]);
          start.setHours(0, 0, 0, 0);
          const end = new Date(start);
          end.setDate(end.getDate() + 7);
          const startKey = dateKey(start);
          const endKey = dateKey(days[6]);
          const todayKey = dateKey(new Date());
          const tasks = collectTaskNodes();
          const completedIds = new Set();
          Object.entries(state.completedArchive || {}).forEach(([dk, items]) => {
            if (dk < startKey || dk > endKey) return;
            (items || []).forEach((item) => completedIds.add(item.taskId || item.id));
          });
          const dueThisWeek = tasks.filter(
            (task) => task.dueDate && task.dueDate >= startKey && task.dueDate <= endKey,
          );
          const unfinishedDue = dueThisWeek.filter((task) => task.status !== "done").length;
          const completionBase = completedIds.size + unfinishedDue;
          const completionRate = completionBase
            ? Math.round((completedIds.size / completionBase) * 100)
            : 0;
          const overdue = tasks
            .filter(
              (task) => task.dueDate && task.dueDate < todayKey && task.status !== "done",
            )
            .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

          const now = Date.now();
          let doingSeconds = 0;
          (state.events || []).forEach((event) => {
            const eventStart = new Date(event.start).getTime();
            const eventEnd = event.end ? new Date(event.end).getTime() : now;
            if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd)) return;
            const overlapStart = Math.max(eventStart, start.getTime());
            const overlapEnd = Math.min(eventEnd, end.getTime(), now);
            if (overlapEnd > overlapStart) doingSeconds += (overlapEnd - overlapStart) / 1000;
          });

          const workload = days.map((day) => {
            const key = dateKey(day);
            const scheduled = (state.calendarTasks || []).filter((task) =>
              calendarTaskOccursOn(task, key, day.getDay()),
            ).length;
            const due = tasks.filter((task) => task.dueDate === key).length;
            const completed = (state.completedArchive || {})[key]?.length || 0;
            return { day, key, scheduled, due, completed, total: scheduled + due };
          });
          return {
            days,
            todayKey,
            completedCount: completedIds.size,
            unfinishedDue,
            completionRate,
            overdue,
            doingSeconds,
            workload,
          };
        }
        function renderWeeklyDashboardHtml() {
          const data = getWeeklyDashboardData();
          const maxWorkload = Math.max(1, ...data.workload.map((day) => day.total));
          const range = `${formatShortDate(dateKey(data.days[0]))} – ${formatShortDate(dateKey(data.days[6]))}`;
          const overduePreview = data.overdue
            .slice(0, 5)
            .map(
              (task) => `<div class="weekly-overdue-item"><span>${escapeHtml(task.text)}</span><span class="weekly-overdue-date">${formatShortDate(task.dueDate)}</span></div>`,
            )
            .join("");
          return `<div class="weekly-dashboard">
      <div class="weekly-dashboard-range">Tuần ${range}</div>
      <div class="weekly-dashboard-metrics">
        <div class="weekly-dashboard-metric">
          <span class="weekly-dashboard-label">Thời gian Doing</span>
          <span class="weekly-dashboard-value">${formatDashboardDuration(data.doingSeconds)}</span>
          <span class="weekly-dashboard-detail">Từ các phiên đã bấm Doing trong tuần</span>
        </div>
        <div class="weekly-dashboard-metric">
          <span class="weekly-dashboard-label">Tỷ lệ hoàn thành</span>
          <span class="weekly-dashboard-value">${data.completionRate}%</span>
          <span class="weekly-dashboard-detail">${data.completedCount} hoàn thành · ${data.unfinishedDue} chưa xong có hạn tuần này</span>
        </div>
        <div class="weekly-dashboard-metric overdue">
          <span class="weekly-dashboard-label">Việc quá hạn</span>
          <span class="weekly-dashboard-value">${data.overdue.length}</span>
          <span class="weekly-dashboard-detail">Chỉ tính task chưa hoàn thành có đặt hạn</span>
        </div>
      </div>
      <div class="weekly-workload-title">Khối lượng theo ngày <span class="weekly-dashboard-detail">(lịch + task đến hạn)</span></div>
      <div class="weekly-workload">${data.workload
        .map((item) => {
          const percent = Math.round((item.total / maxWorkload) * 100);
          return `<div class="weekly-workload-day ${item.key === data.todayKey ? "today" : ""}" title="${item.scheduled} việc trên lịch, ${item.due} task đến hạn, ${item.completed} hoàn thành">
          <span class="weekly-workload-count">${item.total || "–"}</span>
          <div class="weekly-workload-bar-track"><div class="weekly-workload-bar" style="height:${percent}%;"></div></div>
          <span class="weekly-workload-label">${DAY_NAMES[item.day.getDay()]}</span>
        </div>`;
        })
        .join("")}</div>
      ${data.overdue.length ? `<div class="weekly-overdue-list"><div class="weekly-overdue-title">Cần xử lý sớm</div>${overduePreview}${data.overdue.length > 5 ? `<div class="weekly-dashboard-detail">và ${data.overdue.length - 5} việc khác</div>` : ""}</div>` : ""}
    </div>`;
        }
        function renderWeeklyDashboardOnly() {
          const el = document.getElementById("weekly-dashboard");
          if (el) el.innerHTML = renderWeeklyDashboardHtml();
        }
        function setDueDate(id, dueDate) {
          const node = findNodeAny(id);
          if (!node) return;
          node.dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDate || "")
            ? dueDate
            : "";
          render();
          scheduleAutoExport();
        }

        // ---------- drag & drop -> nest as child ----------
        function makeChild(draggedId, targetId) {
          if (draggedId === targetId) return;
          const draggedNode = findNodeAny(draggedId);
          const targetNode = findNodeAny(targetId);
          if (!draggedNode || !targetNode) return;
          if (isPinnedTodayTask(draggedNode)) {
            showToast("Task Hôm nay là cố định và không thể di chuyển");
            return;
          }
          if (isDescendant(draggedNode, targetId)) return; // prevent cycle
          const removed = removeNodeAny(draggedId);
          if (!removed) return;
          alphaInsert(targetNode.children, removed);
          state.collapsed[targetId] = false;
          render();
          scheduleAutoExport();
        }
        function restoreTaskRowFocus(id) {
          requestAnimationFrame(() => {
            document.querySelector(`[data-row-id="${id}"]`)?.focus();
          });
        }
        // Phương án thay thế kéo-thả cho bàn phím: Alt+→ để thụt lề,
        // Alt+← để đưa task ra cấp trên.
        function indentTask(id) {
          const siblings = findParentListAny(id);
          if (!siblings) return;
          const index = siblings.findIndex((node) => node.id === id);
          if (index <= 0) {
            showToast("Cần có task đứng trước để thụt lề");
            return;
          }
          const [node] = siblings.splice(index, 1);
          const newParent = siblings[index - 1];
          newParent.children.push(node);
          state.collapsed[newParent.id] = false;
          render();
          restoreTaskRowFocus(id);
          scheduleAutoExport();
        }
        function outdentTask(id) {
          const parent = findParentNodeAny(id);
          if (!parent || parent._pinned) {
            showToast("Task này không thể đưa ra cấp trên");
            return;
          }
          const parentList = findParentListAny(parent.id);
          const childIndex = parent.children.findIndex((node) => node.id === id);
          const parentIndex = parentList
            ? parentList.findIndex((node) => node.id === parent.id)
            : -1;
          if (childIndex === -1 || parentIndex === -1) return;
          const [node] = parent.children.splice(childIndex, 1);
          parentList.splice(parentIndex + 1, 0, node);
          render();
          restoreTaskRowFocus(id);
          scheduleAutoExport();
        }

        // ---------- calendar tasks (tạo bằng kéo-thả trên lịch) ----------
        // Mỗi việc trên lịch: {id, text, date, start, end, repeatDays}.
        // repeatDays rỗng => việc chỉ diễn ra đúng ngày `date`.
        // repeatDays có giá trị => lặp lại vào các thứ đó, kể từ ngày `date`.
        function addCalendarTask(text, date, start, end, repeatDays) {
          if (!text || !text.trim() || !date) return;
          if (!state.calendarTasks) state.calendarTasks = [];
          state.calendarTasks.push({
            id: genId("ct"),
            text: text.trim(),
            date,
            start,
            end,
            repeatDays: repeatDays && repeatDays.length ? repeatDays.slice() : [],
          });
          renderCalendarOnly();
          renderMiniTimeline();
          scheduleAutoExport();
        }
        function deleteCalendarTask(id) {
          state.calendarTasks = (state.calendarTasks || []).filter(
            (t) => t.id !== id,
          );
          renderCalendarOnly();
          renderMiniTimeline();
          scheduleAutoExport();
        }
        function calendarTaskOccursOn(t, dKey, weekday) {
          if (t.repeatDays && t.repeatDays.length) {
            return t.repeatDays.includes(weekday) && dKey >= t.date;
          }
          return t.date === dKey;
        }

        // ---------- Pomodoro ----------
        // Chu kì 1 pomodoro (120 phút): 25 làm - 5 nghỉ - 25 làm - 5 nghỉ - 25 làm - 5 nghỉ - 15 làm - 15 nghỉ
        // 1 ngày (24h) = 12 pomodoro liên tiếp, bắt đầu từ 0h.
        const POMODORO_PHASES = [
          { dur: 25, type: "work", label: "Làm việc" },
          { dur: 5, type: "break", label: "Nghỉ ngắn" },
          { dur: 25, type: "work", label: "Làm việc" },
          { dur: 5, type: "break", label: "Nghỉ ngắn" },
          { dur: 25, type: "work", label: "Làm việc" },
          { dur: 5, type: "break", label: "Nghỉ ngắn" },
          { dur: 15, type: "work", label: "Làm việc dài" },
          { dur: 15, type: "break", label: "Nghỉ dài" },
        ];
        const POMODORO_CYCLE_MIN = POMODORO_PHASES.reduce(
          (s, p) => s + p.dur,
          0,
        ); // 120 phút
        const POMODORO_PER_DAY = Math.round(1440 / POMODORO_CYCLE_MIN); // 12

        function pomodoroTone(phase) {
          if (phase.type === "work")
            return phase.dur === 15 ? "long-work" : "work";
          return phase.dur === 15 ? "long-break" : "short-break";
        }

        // Trả về danh sách các quãng nghỉ (nghỉ ngắn 5' và nghỉ dài 15') trong
        // 1 ngày (0-1440 phút) theo chu kỳ Pomodoro cố định, dùng để vẽ lên lịch.
        function computePomodoroBreakRanges() {
          const ranges = [];
          for (
            let cycleStart = 0;
            cycleStart < 1440;
            cycleStart += POMODORO_CYCLE_MIN
          ) {
            let acc = cycleStart;
            POMODORO_PHASES.forEach((phase) => {
              if (phase.type === "break") {
                ranges.push({
                  startMin: acc,
                  endMin: acc + phase.dur,
                  label: phase.label,
                });
              }
              acc += phase.dur;
            });
          }
          return ranges;
        }

        function getPomodoroInfo(now) {
          const minutesSinceMidnight =
            now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
          const cycleIndex = Math.floor(
            minutesSinceMidnight / POMODORO_CYCLE_MIN,
          );
          let minuteInCycle = minutesSinceMidnight % POMODORO_CYCLE_MIN;
          let acc = 0;
          for (let i = 0; i < POMODORO_PHASES.length; i++) {
            const phase = POMODORO_PHASES[i];
            if (minuteInCycle < acc + phase.dur) {
              const elapsedMin = minuteInCycle - acc;
              const remainingMin = phase.dur - elapsedMin;
              return {
                cycleIndex,
                phaseIndex: i,
                phase,
                elapsedSec: Math.round(elapsedMin * 60),
                remainingSec: Math.round(remainingMin * 60),
                progressPercent: (elapsedMin / phase.dur) * 100,
              };
            }
            acc += phase.dur;
          }
          // fallback (không nên xảy ra)
          const phase = POMODORO_PHASES[POMODORO_PHASES.length - 1];
          return {
            cycleIndex,
            phaseIndex: POMODORO_PHASES.length - 1,
            phase,
            elapsedSec: 0,
            remainingSec: phase.dur * 60,
            progressPercent: 0,
          };
        }

        function formatMMSS(totalSeconds) {
          const m = Math.floor(totalSeconds / 60);
          const s = totalSeconds % 60;
          return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        }

        function renderTodayPomodoroHtml(info) {
          const completedMinutes = POMODORO_PHASES.slice(0, info.phaseIndex).reduce(
            (total, phase) => total + phase.dur,
            0,
          );
          const elapsedMinutes = completedMinutes + info.elapsedSec / 60;
          const cycleProgress = (elapsedMinutes / POMODORO_CYCLE_MIN) * 100;
          const phaseLabel = `${info.phase.label} (${info.phase.dur} phút)`;
          const segments = POMODORO_PHASES.map((phase, index) => {
            const tone = pomodoroTone(phase);
            const width =
              index < info.phaseIndex
                ? 100
                : index === info.phaseIndex
                  ? info.progressPercent
                  : 0;
            return `<span class="today-pomodoro-segment tone-${tone}" style="flex:${phase.dur}" aria-label="${escapeHtml(phase.label)}, ${phase.dur} phút"><span class="today-pomodoro-segment-fill" style="width:${width}%;"></span></span>`;
          }).join("");
          const pomodoroNumber = (info.cycleIndex % POMODORO_PER_DAY) + 1;
          const currentDoing = findCurrentDoingNode();
          const doingTaskHtml = currentDoing
            ? `<div class="today-pomodoro-doing" aria-live="polite"><span class="today-pomodoro-doing-label">Đang làm</span><span class="today-pomodoro-doing-name">${escapeHtml(currentDoing.text)}</span><span class="today-pomodoro-doing-run" aria-hidden="true"></span></div>`
            : "";

          return `
        <div class="today-pomodoro-header">
          <strong>Chu trình Pomodoro · ${POMODORO_CYCLE_MIN} phút</strong>
          <span>Chu trình ${pomodoroNumber}/${POMODORO_PER_DAY}</span>
        </div>
        <div class="today-pomodoro-cycle" role="progressbar" aria-label="Tiến độ chu trình Pomodoro 2 giờ" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(cycleProgress)}" aria-valuetext="${escapeHtml(phaseLabel)}, còn ${formatMMSS(info.remainingSec)}">
          ${segments}
        </div>
        <div class="today-pomodoro-meta">
          <span class="today-pomodoro-status">${escapeHtml(phaseLabel)}</span>
          <span>Còn ${formatMMSS(info.remainingSec)}</span>
        </div>
        ${doingTaskHtml}
      `;
        }

        function renderPomodoro() {
          const widget = document.getElementById("pomodoro-widget");
          if (!widget) return;
          const now = new Date();
          const info = getPomodoroInfo(now);

          const pomodoroNumber = (info.cycleIndex % POMODORO_PER_DAY) + 1;
          const phaseLabel = `${info.phase.label} (${info.phase.dur}p)`;
          const isTodayPomodoroBar = !!widget.closest("#today-pomodoro-slot");

          if (isTodayPomodoroBar) {
            widget.innerHTML = renderTodayPomodoroHtml(info);
            return;
          }

          const collapsedPomo = isSectionCollapsed("pomodoro");
          widget.innerHTML = `
        <div class="pomodoro-title widget-title-flex">
          <span>Pomodoro ${pomodoroNumber}/${POMODORO_PER_DAY}</span>
          <button type="button" class="widget-toggle-btn" id="pomodoro-collapse-btn" aria-label="${collapsedPomo ? "Hiện" : "Ẩn"} Pomodoro" aria-expanded="${!collapsedPomo}">${collapsedPomo ? "▸" : "▾"}</button>
        </div>
        <div class="widget-body" style="${collapsedPomo ? "display:none;" : ""}">
          <div class="pomodoro-phase-label ${info.phase.type}">${escapeHtml(phaseLabel)}</div>
          <div class="pomodoro-timer">${formatMMSS(info.remainingSec)}</div>
          <div class="pomodoro-progress-track">
            <div class="pomodoro-progress-fill ${info.phase.type}" style="width:${info.progressPercent}%;"></div>
          </div>
          <div class="pomodoro-meta">Còn lại trong giai đoạn này</div>
        </div>
      `;
          document
            .getElementById("pomodoro-collapse-btn")
            ?.addEventListener("click", () =>
              toggleWidgetCollapse("pomodoro", renderPomodoro),
            );
        }

        function startPomodoroTicking() {
          renderPomodoro();
          setInterval(renderPomodoro, 1000);
        }

        function formatElapsed(totalSeconds) {
          const h = Math.floor(totalSeconds / 3600);
          const m = Math.floor((totalSeconds % 3600) / 60);
          const s = totalSeconds % 60;
          if (h > 0)
            return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
          return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        }

        function renderCurrentDoingWidget() {
          const widget = document.getElementById("current-doing-widget");
          if (!widget) return;
          const n = findCurrentDoingNode();
          if (!n) {
            widget.innerHTML = `
        <div class="current-doing-title"><span class="current-doing-dot" style="background:#6e6e73; animation:none;"></span>Đang làm</div>
        <div class="current-doing-empty">Chưa có việc nào đang làm</div>
      `;
            return;
          }
          const elapsedSec = n.startTime
            ? Math.max(
                0,
                Math.floor(
                  (Date.now() - new Date(n.startTime).getTime()) / 1000,
                ),
              )
            : 0;
          widget.innerHTML = `
        <div class="current-doing-title"><span class="current-doing-dot"></span>Đang làm</div>
        <div class="current-doing-text">${escapeHtml(n.text)}</div>
        <div class="current-doing-time">⏱ ${formatElapsed(elapsedSec)}</div>
        <div class="current-doing-actions">
          <button class="btn btn-pending" data-action="pending" data-id="${n.id}">Pending</button>
          <button class="btn btn-done" data-action="done" data-id="${n.id}">Xong</button>
        </div>
      `;
          widget
            .querySelector('[data-action="pending"]')
            ?.addEventListener("click", () => setPending(n.id));
          widget
            .querySelector('[data-action="done"]')
            ?.addEventListener("click", () => setDone(n.id));
        }

        // ---------- Mini timeline: toàn bộ khung 8h-24h (16 tiếng) ----------
        const MINI_TL_PX_PER_MIN = 1.2; // 1.2px / phút => ~1152px cho 16 giờ

        function buildMiniTlBlock(
          top,
          height,
          text,
          typeClass,
          kind,
          id,
          title,
          z,
        ) {
          const delBtnHtml =
            kind === "pomo"
              ? ""
              : `<button type="button" class="cal-event-del" data-mini-kind="${kind}" data-mini-id="${id}" aria-label="Xóa ${escapeHtml(text)}">×</button>`;
          const pointerStyle = kind === "pomo" ? " pointer-events:none;" : "";
          return `<div class="cal-event ${typeClass}" style="position:absolute; left:2px; right:2px; top:${top}px; height:${height}px; z-index:${z};${pointerStyle}" title="${escapeHtml(title)}">
        <span class="cal-event-label">${escapeHtml(text)}</span>
        ${delBtnHtml}
      </div>`;
        }

        function renderMiniTimeline() {
          const widget = document.getElementById("mini-timeline-widget");
          if (!widget) return;
          const now = new Date();
          const todayKey = dateKey(now);
          const todayWeekday = now.getDay();
          const nowMin =
            now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
          const winStart = CAL_HOUR_START * 60;
          const winEnd = 1440;
          const trackHeight = (winEnd - winStart) * MINI_TL_PX_PER_MIN;

          const minToTop = (m) => (m - winStart) * MINI_TL_PX_PER_MIN;

          // vạch chia mốc mỗi giờ
          let rulerHtml = "";
          for (let m = winStart; m <= winEnd; m += 60) {
            const top = minToTop(m);
            const norm = ((Math.round(m) % 1440) + 1440) % 1440;
            rulerHtml += `<div class="mini-tl-ruler-line" style="top:${top}px;"></div><div class="mini-tl-ruler-label" style="top:${top}px;">${minutesToHHMMStr(norm)}</div>`;
          }

          let blocksHtml = "";
          let miniZ = 1;

          computePomodoroBreakRanges().forEach((b) => {
            if (b.endMin <= winStart || b.startMin >= winEnd) return;
            const cs = Math.max(b.startMin, winStart);
            const ce = Math.min(b.endMin, winEnd);
            const top = minToTop(cs);
            const height = Math.max((ce - cs) * MINI_TL_PX_PER_MIN, 6);
            blocksHtml += buildMiniTlBlock(
              top,
              height,
              "☕ " + b.label,
              "is-pomo-break",
              "pomo",
              "",
              `${b.label} (Pomodoro)`,
              0,
            );
          });

          state.events
            .filter((e) => e.date === todayKey)
            .forEach((ev) => {
              const start = new Date(ev.start);
              const end = ev.end ? new Date(ev.end) : now;
              let sm =
                start.getHours() * 60 +
                start.getMinutes() +
                start.getSeconds() / 60;
              let em =
                end.getHours() * 60 +
                end.getMinutes() +
                end.getSeconds() / 60;
              if (em <= sm) em = sm + 1;
              if (em < winStart || sm > winEnd) return;
              const cs = Math.max(sm, winStart);
              const ce = Math.min(em, winEnd);
              const top = minToTop(cs);
              const height = Math.max((ce - cs) * MINI_TL_PX_PER_MIN, 16);
              const isYellow = ev.end === null || ev.incomplete;
              const title = `${ev.text}: ${fmtTime(start)} – ${ev.end ? fmtTime(end) : "đang chạy"}`;
              blocksHtml += buildMiniTlBlock(
                top,
                height,
                ev.text,
                isYellow ? "is-doing" : "is-done",
                "event",
                ev.id,
                title,
                miniZ++,
              );
            });

          (state.calendarTasks || [])
            .filter((t) => calendarTaskOccursOn(t, todayKey, todayWeekday))
            .forEach((t) => {
              const [sh, sm2] = t.start.split(":").map(Number);
              const [eh, em2] = t.end.split(":").map(Number);
              let sm = sh * 60 + sm2;
              let em = eh * 60 + em2;
              if (em <= sm) em = sm + 30;
              if (em < winStart || sm > winEnd) return;
              const cs = Math.max(sm, winStart);
              const ce = Math.min(em, winEnd);
              const top = minToTop(cs);
              const height = Math.max((ce - cs) * MINI_TL_PX_PER_MIN, 16);
              const isRepeating = t.repeatDays && t.repeatDays.length > 0;
              const title = `${t.text}: ${t.start} – ${t.end}${isRepeating ? " (lặp lại)" : ""}`;
              blocksHtml += buildMiniTlBlock(
                top,
                height,
                (isRepeating ? "🔁 " : "") + t.text,
                "is-caltask",
                "caltask",
                t.id,
                title,
                0,
              );
            });

          const nowInRange = nowMin >= winStart && nowMin <= winEnd;
          const nowTop = minToTop(nowMin);
          const nowLineHtml = nowInRange
            ? `<div class="mini-tl-now-line" style="top:${nowTop}px;"><span class="mini-tl-now-dot"></span></div>`
            : "";

          const collapsedMini = isSectionCollapsed("mini-timeline");
          widget.innerHTML = `
        <div class="mini-timeline-title widget-title-flex">
          <span>⏱ Khung giờ (8h–24h)</span>
          <button type="button" class="widget-toggle-btn" id="mini-tl-collapse-btn" aria-label="${collapsedMini ? "Hiện" : "Ẩn"} khung giờ" aria-expanded="${!collapsedMini}">${collapsedMini ? "▸" : "▾"}</button>
        </div>
        <div class="widget-body" style="${collapsedMini ? "display:none;" : ""}">
          <div class="mini-timeline-track" style="height:${trackHeight}px;">
            ${rulerHtml}
            ${blocksHtml}
            ${nowLineHtml}
          </div>
        </div>
      `;
          document
            .getElementById("mini-tl-collapse-btn")
            ?.addEventListener("click", () =>
              toggleWidgetCollapse("mini-timeline", renderMiniTimeline),
            );
          widget.querySelectorAll(".cal-event-del").forEach((btn) => {
            btn.addEventListener("mousedown", (e) => e.stopPropagation());
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              const kind = btn.dataset.miniKind;
              const id = btn.dataset.miniId;
              if (kind === "event") deleteEvent(id);
              else deleteCalendarTask(id);
            });
          });
        }

        function renderNode(node, depth, prefix) {
          const hasChildren = node.children.length > 0;
          const hasSearch = searchQuery && searchQuery.trim().length > 0;
          const isCollapsed = hasSearch ? false : !!state.collapsed[node.id];
          const progress = countProgress(node);
          const isKnowledge = node.kind === "kienthuc";
          const isPinnedToday = isPinnedTodayTask(node);
          const contentInfo = noteContentInfo(node.note);
          const contentLabel = noteContentLabel(contentInfo);
          const rowCls = isKnowledge
            ? "kienthuc"
            : node.status === "doing"
              ? "doing"
              : node.status === "done"
                ? "done"
              : node.status === "pending"
                ? "pending"
                : "";

          let html = `<div>`;
          const statusText = isKnowledge
            ? "Kiến thức"
            : node.status === "doing"
              ? "Đang làm"
              : node.status === "done"
                ? "Đã hoàn thành"
                : node.status === "pending"
                  ? "Đang chờ"
                  : "Chưa bắt đầu";
          const rowLabel = isPinnedToday
            ? "Hôm nay. Task cố định để ghi các việc làm trong ngày."
            : `${escapeHtml(node.text)}. Trạng thái: ${statusText}. Alt Shift mũi tên phải để thụt lề, Alt Shift mũi tên trái để đưa ra cấp trên.`;
          html += `<div class="row ${rowCls}${isPinnedToday ? " fixed-today" : ""}" data-row-id="${node.id}" style="margin-left:${depth * 16}px;" draggable="${!isPinnedToday}" tabindex="0" role="group" aria-roledescription="task" aria-label="${rowLabel}">`;
          html += isPinnedToday
            ? `<span class="drag-handle" aria-hidden="true"></span>`
            : `<span class="drag-handle" title="Kéo để chuyển thành con của task khác" aria-hidden="true">⠿</span>`;
          if (hasChildren)
            html += `<button class="toggle-btn" data-action="collapse" data-id="${node.id}" aria-label="${isCollapsed ? "Mở rộng" : "Thu gọn"} ${escapeHtml(node.text)}" aria-expanded="${!isCollapsed}">${isCollapsed ? "+" : "−"}</button>`;
          else html += `<div class="toggle-btn leaf"></div>`;

          html += `<span class="idx">${prefix}</span>`;
          if (isPinnedToday) {
            html += `<div class="label fixed-today-label">${escapeHtml(node.text)}</div>`;
          } else {
            html += `<div class="label ${node.status === "done" ? "done-text" : ""}" data-edit="${node.id}" tabindex="0" role="button" aria-label="Sửa tên ${escapeHtml(node.text)}. Trạng thái: ${statusText}">${escapeHtml(node.text)}</div>`;
          }
          if (!isPinnedToday)
            html += `<span class="note-content-info${contentInfo ? "" : " is-empty"}" data-note-info-for="${node.id}" title="${escapeHtml(contentLabel || "Chưa có nội dung")}">${escapeHtml(contentLabel)}</span>`;

          if (!isKnowledge && !isPinnedToday) {
            if (node.status === "doing" && node.startTime)
              html += `<span class="time-info">bắt đầu ${fmtTime(new Date(node.startTime))}</span>`;
            if (node.status === "done" && node.startTime && node.endTime)
              html += `<span class="time-info">${fmtTime(new Date(node.startTime))} – ${fmtTime(new Date(node.endTime))}</span>`;

            if (node.status === "doing")
              html += `<span class="status-tag doing">▶ DOING</span>`;
            if (node.status === "done")
              html += `<span class="status-tag done">✓ DONE</span>`;
            if (node.status === "pending")
              html += `<span class="status-tag pending">⏸ PENDING</span>`;
            if (hasChildren)
              html += `<label class="focus-toggle" title="Chế độ tập trung: tự động Doing lần lượt từng việc con">
        <input type="checkbox" data-action="focus-toggle" data-id="${node.id}" ${state.focusMode[node.id] ? "checked" : ""} />
        <span>Tập trung</span>
      </label>`;
            html += `<label class="due-date-control" title="Hạn hoàn thành">Hạn
        <input type="date" data-action="set-due-date" data-id="${node.id}" value="${node.dueDate || ""}" />
      </label>`;
          }
          if (progress)
            html += `<span class="pill-count">${progress.done}/${progress.total}</span>`;

          html += `<div class="actions">`;
          html += `<button class="btn btn-add" data-action="add-child" data-id="${node.id}">+ Con</button>`;
          if (!isPinnedToday)
            html += `<button class="btn btn-note" data-action="toggle-note" data-id="${node.id}" aria-expanded="false">📖 Nội dung</button>`;
          if (!isKnowledge && !isPinnedToday) {
            html += `<button class="btn btn-doing ${node.status === "doing" ? "active" : ""}" data-action="doing" data-id="${node.id}" aria-pressed="${node.status === "doing"}">▶ Doing</button>`;
            html += `<button class="btn btn-pending ${node.status === "pending" ? "active" : ""}" data-action="pending" data-id="${node.id}" aria-pressed="${node.status === "pending"}">⏸ Pending</button>`;
            html += `<button class="btn btn-done ${node.status === "done" ? "active" : ""}" data-action="done" data-id="${node.id}" aria-pressed="${node.status === "done"}">✓ Hoàn thành</button>`;
          }
          // nút Chuyển ngày mai chỉ hiện khi là con trực tiếp của todayTask
          if (
            !isKnowledge &&
            state.todayTask &&
            state.todayTask.children.some((c) => c.id === node.id)
          ) {
            html += `<button class="btn btn-tomorrow" data-action="move-tomorrow" data-id="${node.id}">→ Ngày mai</button>`;
          }
          if (!isPinnedToday)
            html += `<button class="btn btn-del" data-action="delete" data-id="${node.id}">Xóa</button>`;
          html += `</div></div>`;

          html += `<div class="child-input-row" data-input-for="${node.id}" style="display:none; margin-left:${(depth + 1) * 16}px;">
      <input type="text" placeholder="Nhập nhiệm vụ con (ngăn cách bằng dấu chấm phẩy)" data-child-input="${node.id}" />
      <button class="voice-btn small" data-action="voice-child" data-id="${node.id}" title="Thêm bằng giọng nói" aria-label="Thêm task con bằng giọng nói">🎤</button>
      <button data-action="confirm-add-child" data-id="${node.id}">Thêm</button>
    </div>`;

          if (!isPinnedToday) {
            html += `<div class="note-editor-wrap" data-note-wrap-for="${node.id}" style="display:none; margin-left:${(depth + 1) * 16}px;">
      <div class="note-toolbar" role="toolbar" aria-label="Công cụ soạn thảo nội dung task">
        <button type="button" class="note-tool-btn" data-note-cmd="bold" data-id="${node.id}" title="In đậm" aria-label="In đậm"><b>B</b></button>
        <button type="button" class="note-tool-btn" data-note-cmd="italic" data-id="${node.id}" title="In nghiêng" aria-label="In nghiêng"><i>I</i></button>
        <button type="button" class="note-tool-btn" data-note-cmd="underline" data-id="${node.id}" title="Gạch chân" aria-label="Gạch chân"><u>U</u></button>
        <button type="button" class="note-tool-btn" data-note-cmd="strikeThrough" data-id="${node.id}" title="Gạch ngang" aria-label="Gạch ngang"><s>S</s></button>
        <label class="note-tool-btn note-color-control" title="Màu chữ">A
          <input type="color" value="#f2f2f2" data-note-color="${node.id}" aria-label="Chọn màu chữ" />
        </label>
        <label class="note-tool-btn note-color-control" title="Màu nền chữ">▉
          <input type="color" value="#4b2d75" data-note-highlight="${node.id}" aria-label="Chọn màu nền chữ" />
        </label>
        <select class="note-font-size" data-note-font-size="${node.id}" aria-label="Chọn cỡ chữ" title="Cỡ chữ">
          <option value="">Cỡ chữ</option>
          <option value="2">12 px</option>
          <option value="3">14 px</option>
          <option value="4">16 px</option>
          <option value="5">18 px</option>
          <option value="6">24 px</option>
          <option value="7">30 px</option>
        </select>
        <span class="note-toolbar-divider" aria-hidden="true"></span>
        <button type="button" class="note-tool-btn" data-note-cmd="formatBlock:H1" data-id="${node.id}" title="Tiêu đề lớn">H1</button>
        <button type="button" class="note-tool-btn" data-note-cmd="formatBlock:H2" data-id="${node.id}" title="Tiêu đề vừa">H2</button>
        <button type="button" class="note-tool-btn" data-note-cmd="formatBlock:H3" data-id="${node.id}" title="Tiêu đề nhỏ">H3</button>
        <button type="button" class="note-tool-btn" data-note-cmd="formatBlock:BLOCKQUOTE" data-id="${node.id}" title="Trích dẫn" aria-label="Trích dẫn">❝</button>
        <button type="button" class="note-tool-btn" data-note-cmd="formatBlock:PRE" data-id="${node.id}" title="Khối mã" aria-label="Khối mã">&lt;/&gt;</button>
        <span class="note-toolbar-divider" aria-hidden="true"></span>
        <button type="button" class="note-tool-btn" data-note-cmd="insertUnorderedList" data-id="${node.id}" title="Danh sách gạch đầu dòng">• List</button>
        <button type="button" class="note-tool-btn" data-note-cmd="insertOrderedList" data-id="${node.id}" title="Danh sách đánh số">1. List</button>
        <button type="button" class="note-tool-btn" data-note-action="insert-link" data-id="${node.id}" title="Chèn liên kết" aria-label="Chèn liên kết">🔗 Link</button>
        <button type="button" class="note-tool-btn" data-note-action="insert-table" data-id="${node.id}" title="Chèn bảng" aria-label="Chèn bảng">▦ Bảng</button>
        <span class="note-toolbar-divider" aria-hidden="true"></span>
        <button type="button" class="note-tool-btn" data-note-action="insert-image-url" data-id="${node.id}" title="Chèn ảnh bằng URL" aria-label="Chèn ảnh bằng URL">🖼 URL</button>
        <label class="note-tool-btn note-upload-btn" title="Tải ảnh từ máy" aria-label="Tải ảnh từ máy">⬆ Ảnh
          <input type="file" accept="image/*" data-note-image="${node.id}" style="display:none;" />
        </label>
        <button type="button" class="note-tool-btn" data-note-action="toggle-source" data-id="${node.id}" title="Sửa mã HTML" aria-label="Sửa mã HTML" aria-pressed="false">&lt;/&gt; HTML</button>
      </div>
      <div class="note-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Nội dung task" data-note-editor="${node.id}">${sanitizeNoteHtml(node.note || "")}</div>
      <textarea class="note-source-editor" data-note-source="${node.id}" aria-label="Mã HTML của nội dung task" spellcheck="false" style="display:none;"></textarea>
    </div>`;
          }

          if (hasChildren) {
            html += `<div style="${isCollapsed ? "display:none;" : ""}">`;
            let visibleChildren = state.showCompletedTasks
              ? node.children
              : node.children.filter((c) => c.status !== "done");
            if (hasSearch) {
              visibleChildren = visibleChildren.filter((c) =>
                nodeMatchesSearch(c, searchQuery),
              );
            }
            visibleChildren.forEach((c, i) => {
              html += renderNode(c, depth + 1, `${prefix}.${i + 1}`);
            });
            html += `</div>`;
          }
          html += `</div>`;
          return html;
        }

        // ---------- Calendar ----------
        function getWeekDates(offset) {
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const dow = today.getDay();
          const monday = new Date(today);
          monday.setDate(today.getDate() - ((dow + 6) % 7) + offset * 7);
          const days = [];
          for (let i = 0; i < 7; i++) {
            const d = new Date(monday);
            d.setDate(monday.getDate() + i);
            days.push(d);
          }
          return days;
        }
        function getDayDate(offset) {
          const d = new Date();
          d.setHours(0, 0, 0, 0);
          d.setDate(d.getDate() + offset);
          return d;
        }

        function renderCalendar() {
          const todayKey = dateKey(new Date());
          let days, navLabel;
          if (calView === "week") {
            days = getWeekDates(weekOffset);
            navLabel = `${days[0].getDate()}/${days[0].getMonth() + 1} – ${days[6].getDate()}/${days[6].getMonth() + 1}/${days[6].getFullYear()}`;
          } else {
            const d = getDayDate(dayOffset);
            days = [d];
            navLabel = `${DAY_NAMES[d.getDay()]}, ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
          }

          let html = `<div class="cal-nav">
      <button data-action="cal-prev" aria-label="Xem khoảng thời gian trước">‹</button>
      <span class="cal-nav-label">${navLabel}</span>
      <button data-action="cal-next" aria-label="Xem khoảng thời gian tiếp theo">›</button>
    </div>`;

          html += `<div class="cal-scroll"><div class="cal-wrap" style="min-width:${days.length === 1 ? "320px" : "600px"};"><div class="cal-grid" id="cal-grid-inner" style="grid-template-columns: 44px repeat(${days.length}, 1fr);">`;
          html += `<div class="cal-corner"></div>`;
          days.forEach((d) => {
            const key = dateKey(d);
            html += `<div class="cal-head-cell ${key === todayKey ? "today" : ""}">${DAY_NAMES[d.getDay()]}<br>${d.getDate()}/${d.getMonth() + 1}</div>`;
          });

          for (let h = CAL_HOUR_START; h < 24; h++) {
            html += `<div class="cal-hour-label">${String(h).padStart(2, "0")}:00</div>`;
            days.forEach((d, dayIdx) => {
              html += `<div class="cal-cell" data-day="${dayIdx}" data-hour="${h}"></div>`;
            });
          }
          html += `</div></div></div>`;
          return { html, days };
        }

        function deleteEvent(id) {
          state.events = state.events.filter((e) => e.id !== id);
          renderCalendarOnly();
          renderMiniTimeline();
          scheduleAutoExport();
        }

        function placeEvents(days) {
          const grid = document.getElementById("cal-grid-inner");
          if (!grid) return;
          const dayKeys = days.map(dateKey);
          const now = new Date();
          const rangeStart = CAL_HOUR_START * 60;
          state.events.forEach((ev) => {
            const dayIdx = dayKeys.indexOf(ev.date);
            if (dayIdx === -1) return;
            const start = new Date(ev.start);
            const end = ev.end ? new Date(ev.end) : now;
            const startMinutes = start.getHours() * 60 + start.getMinutes();
            let endMinutes = end.getHours() * 60 + end.getMinutes();
            if (endMinutes <= startMinutes) endMinutes = startMinutes + 5;
            if (endMinutes <= rangeStart) return; // nằm hoàn toàn trước 8h -> ẩn
            const clampedStart = Math.max(startMinutes, rangeStart);
            const top = ((clampedStart - rangeStart) / 60) * ROW_H;
            const height = Math.max(
              ((endMinutes - clampedStart) / 60) * ROW_H,
              14,
            );
            const cell = grid.querySelector(
              `.cal-cell[data-day="${dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
            );
            if (!cell) return;
            const block = document.createElement("div");
            const isYellow = ev.end === null || ev.incomplete;
            block.className =
              "cal-event " + (isYellow ? "is-doing" : "is-done");
            block.style.top = top + "px";
            block.style.height = height + "px";
            block.style.zIndex = String(calZCounter++);
            block.title = `${ev.text}: ${fmtTime(start)} – ${ev.end ? fmtTime(end) : "đang chạy"}${ev.incomplete ? " (đã bỏ Doing)" : ""}`;

            const label = document.createElement("span");
            label.className = "cal-event-label";
            label.textContent = ev.text;
            block.appendChild(label);

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "cal-event-del";
            delBtn.textContent = "×";
            delBtn.title = "Xóa mốc thời gian này";
            block.appendChild(delBtn);

            cell.style.position = cell.style.position || "relative";
            cell.appendChild(block);
            delBtn.addEventListener("mousedown", (e) => {
              e.stopPropagation();
            });
            delBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              deleteEvent(ev.id);
            });
          });
        }

        function placePomodoroBreaks(days) {
          const grid = document.getElementById("cal-grid-inner");
          if (!grid) return;
          const rangeStart = CAL_HOUR_START * 60;
          const breaks = computePomodoroBreakRanges();
          days.forEach((d, dayIdx) => {
            const cell = grid.querySelector(
              `.cal-cell[data-day="${dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
            );
            if (!cell) return;
            breaks.forEach((b) => {
              if (b.endMin <= rangeStart) return;
              const clampedStart = Math.max(b.startMin, rangeStart);
              const top = ((clampedStart - rangeStart) / 60) * ROW_H;
              const height = Math.max(
                ((b.endMin - clampedStart) / 60) * ROW_H,
                6,
              );
              const block = document.createElement("div");
              block.className = "cal-event is-pomo-break";
              block.style.top = top + "px";
              block.style.height = height + "px";
              block.style.pointerEvents = "none";
              block.title = `${b.label} (Pomodoro)`;
              const label = document.createElement("span");
              label.className = "cal-event-label";
              label.textContent = "☕ " + b.label;
              block.appendChild(label);
              cell.style.position = cell.style.position || "relative";
              cell.appendChild(block);
            });
          });
        }

        function placeCalendarTasks(days) {
          const grid = document.getElementById("cal-grid-inner");
          if (!grid) return;
          const rangeStart = CAL_HOUR_START * 60;
          days.forEach((d, dayIdx) => {
            const dKey = dateKey(d);
            const weekday = d.getDay();
            const items = (state.calendarTasks || []).filter((t) =>
              calendarTaskOccursOn(t, dKey, weekday),
            );
            items.forEach((t) => {
              const [sh, sm] = t.start.split(":").map(Number);
              const [eh, em] = t.end.split(":").map(Number);
              let startMinutes = sh * 60 + sm;
              let endMinutes = eh * 60 + em;
              if (endMinutes <= startMinutes) endMinutes = startMinutes + 30;
              if (endMinutes <= rangeStart) return; // nằm hoàn toàn trước 8h -> ẩn
              const clampedStart = Math.max(startMinutes, rangeStart);
              const top = ((clampedStart - rangeStart) / 60) * ROW_H;
              const height = Math.max(
                ((endMinutes - clampedStart) / 60) * ROW_H,
                14,
              );
              const cell = grid.querySelector(
                `.cal-cell[data-day="${dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
              );
              if (!cell) return;
              const isRepeating = t.repeatDays && t.repeatDays.length > 0;
              const block = document.createElement("div");
              block.className = "cal-event is-caltask";
              block.style.top = top + "px";
              block.style.height = height + "px";
              block.title = `${t.text}: ${t.start} – ${t.end}${isRepeating ? " (lặp lại " + t.repeatDays.map((wd) => DAY_NAMES[wd]).join(", ") + ")" : ""}`;
              block.dataset.caltaskId = t.id;

              const label = document.createElement("span");
              label.className = "cal-event-label";
              label.textContent = (isRepeating ? "🔁 " : "") + t.text;
              block.appendChild(label);

              const delBtn = document.createElement("button");
              delBtn.type = "button";
              delBtn.className = "cal-event-del";
              delBtn.textContent = "×";
              delBtn.title = "Xóa việc này";
              block.appendChild(delBtn);

              cell.style.position = cell.style.position || "relative";
              cell.appendChild(block);
              block.addEventListener("click", (e) => {
                e.stopPropagation();
                openCalTaskPopup(t, e.clientX, e.clientY);
              });
              delBtn.addEventListener("mousedown", (e) => {
                e.stopPropagation();
              });
              delBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                deleteCalendarTask(t.id);
              });
            });
          });
        }

        // ---------- kéo-thả để tạo việc mới trên lịch (kiểu Google Calendar) ----------
        let calDragMoveHandler = null;
        let calDragUpHandler = null;

        function minutesToHHMMStr(mins) {
          const m = Math.max(0, Math.min(1440, Math.round(mins)));
          const hh = Math.min(23, Math.floor(m / 60));
          const mm = m % 60;
          return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        }

        let calPopupOutsideHandler = null;

        function closeCalPopup() {
          const el = document.getElementById("cal-popup");
          if (el) el.remove();
          if (calPopupOutsideHandler) {
            document.removeEventListener("click", calPopupOutsideHandler);
            calPopupOutsideHandler = null;
          }
        }

        function positionCalPopup(popup, x, y) {
          document.body.appendChild(popup);
          const pw = popup.offsetWidth || 220;
          const ph = popup.offsetHeight || 200;
          let left = x;
          let top = y;
          if (left + pw > window.innerWidth) left = window.innerWidth - pw - 10;
          if (top + ph > window.innerHeight) top = window.innerHeight - ph - 10;
          popup.style.left = Math.max(8, left) + "px";
          popup.style.top = Math.max(8, top) + "px";
          if (calPopupOutsideHandler) {
            document.removeEventListener("click", calPopupOutsideHandler);
            calPopupOutsideHandler = null;
          }
          setTimeout(() => {
            calPopupOutsideHandler = (e) => {
              if (!popup.contains(e.target)) {
                closeCalPopup();
              }
            };
            document.addEventListener("click", calPopupOutsideHandler);
          }, 0);
        }

        function openCalQuickCreate(dateStr, startMin, endMin, x, y) {
          closeCalPopup();
          const selectedDays = new Set();
          const popup = document.createElement("div");
          popup.id = "cal-popup";
          popup.className = "cal-quickcreate";
          popup.innerHTML = `
      <div class="cal-popup-time">${minutesToHHMMStr(startMin)} – ${minutesToHHMMStr(endMin)}</div>
      <input type="text" class="cal-popup-input" placeholder="Tên công việc..." />
      <input type="date" class="cal-popup-date" value="${dateStr}" />
      <div class="cal-popup-repeat-label">Lặp lại vào (tùy chọn):</div>
      <div class="cal-popup-repeat">
        ${DAY_NAMES.map((d, i) => `<button type="button" class="cal-repeat-chip" data-weekday="${i}">${d}</button>`).join("")}
      </div>
      <div class="cal-popup-actions">
        <button type="button" class="cal-popup-cancel">Hủy</button>
        <button type="button" class="cal-popup-save">Lưu</button>
      </div>
    `;
          positionCalPopup(popup, x, y);
          popup.querySelectorAll(".cal-repeat-chip").forEach((chip) => {
            chip.addEventListener("click", () => {
              const wd = Number(chip.dataset.weekday);
              if (selectedDays.has(wd)) {
                selectedDays.delete(wd);
                chip.classList.remove("active");
              } else {
                selectedDays.add(wd);
                chip.classList.add("active");
              }
            });
          });
          const input = popup.querySelector(".cal-popup-input");
          const dateInput = popup.querySelector(".cal-popup-date");
          input.focus();
          function save() {
            if (!input.value.trim()) {
              input.focus();
              return;
            }
            addCalendarTask(
              input.value,
              dateInput.value || dateStr,
              minutesToHHMMStr(startMin),
              minutesToHHMMStr(endMin),
              [...selectedDays],
            );
            closeCalPopup();
          }
          popup.querySelector(".cal-popup-save").addEventListener("click", save);
          popup
            .querySelector(".cal-popup-cancel")
            .addEventListener("click", closeCalPopup);
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") closeCalPopup();
          });
          dateInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") closeCalPopup();
          });
        }


        function openCalTaskPopup(task, x, y) {
          closeCalPopup();
          const isRepeating = task.repeatDays && task.repeatDays.length > 0;
          const popup = document.createElement("div");
          popup.id = "cal-popup";
          popup.className = "cal-quickcreate";
          popup.innerHTML = `
      <div class="cal-popup-time">${escapeHtml(task.text)}</div>
      <div class="cal-popup-repeat-label">${task.start} – ${task.end}${isRepeating ? " · lặp lại " + task.repeatDays.map((d) => DAY_NAMES[d]).join(", ") : ""}</div>
      <div class="cal-popup-actions">
        <button type="button" class="cal-popup-cancel">Đóng</button>
        <button type="button" class="cal-popup-delete">Xóa</button>
      </div>
    `;
          positionCalPopup(popup, x, y);
          popup
            .querySelector(".cal-popup-cancel")
            .addEventListener("click", closeCalPopup);
          popup.querySelector(".cal-popup-delete").addEventListener("click", () => {
            deleteCalendarTask(task.id);
            closeCalPopup();
          });
        }

        function attachCalendarDragCreate(days) {
          const grid = document.getElementById("cal-grid-inner");
          if (!grid) return;
          const dayKeys = days.map(dateKey);
          const rangeStart = CAL_HOUR_START * 60;
          const visibleHours = 24 - CAL_HOUR_START;
          let dragging = null; // {dayIdx, startMin, curMin}

          function minutesFromEvent(e, dayIdx) {
            const cell = grid.querySelector(
              `.cal-cell[data-day="${dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
            );
            if (!cell) return rangeStart;
            const rect = cell.getBoundingClientRect();
            let y = e.clientY - rect.top;
            y = Math.max(0, Math.min(y, visibleHours * ROW_H - 1));
            let minutes = rangeStart + (y / ROW_H) * 60;
            minutes = Math.round(minutes / 15) * 15;
            return Math.max(rangeStart, Math.min(minutes, 1440));
          }

          function renderSelectionBox() {
            grid
              .querySelectorAll(".cal-drag-select")
              .forEach((el) => el.remove());
            if (!dragging) return;
            const cell = grid.querySelector(
              `.cal-cell[data-day="${dragging.dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
            );
            if (!cell) return;
            const s = Math.min(dragging.startMin, dragging.curMin);
            const en = Math.max(dragging.startMin, dragging.curMin, s + 15);
            const box = document.createElement("div");
            box.className = "cal-drag-select";
            box.style.top = ((s - rangeStart) / 60) * ROW_H + "px";
            box.style.height =
              Math.max(((en - s) / 60) * ROW_H, 6) + "px";
            cell.style.position = cell.style.position || "relative";
            cell.appendChild(box);
          }

          grid.querySelectorAll(".cal-cell").forEach((cellEl) => {
            cellEl.addEventListener("mousedown", (e) => {
              if (e.button !== 0) return;
              if (e.target.closest(".cal-event")) return;
              const dayIdx = Number(cellEl.dataset.day);
              const startMin = minutesFromEvent(e, dayIdx);
              dragging = { dayIdx, startMin, curMin: startMin + 30 };
              renderSelectionBox();
              e.preventDefault();
            });
          });

          if (calDragMoveHandler)
            document.removeEventListener("mousemove", calDragMoveHandler);
          if (calDragUpHandler)
            document.removeEventListener("mouseup", calDragUpHandler);

          calDragMoveHandler = (e) => {
            if (!dragging) return;
            dragging.curMin = minutesFromEvent(e, dragging.dayIdx);
            renderSelectionBox();
          };
          calDragUpHandler = (e) => {
            if (!dragging) return;
            if (e.button !== 0) return;
            const d = dragging;
            dragging = null;
            grid
              .querySelectorAll(".cal-drag-select")
              .forEach((el) => el.remove());
            const s = Math.min(d.startMin, d.curMin);
            const en = Math.max(d.startMin, d.curMin, s + 15);
            openCalQuickCreate(dayKeys[d.dayIdx], s, en, e.clientX, e.clientY);
          };
          document.addEventListener("mousemove", calDragMoveHandler);
          document.addEventListener("mouseup", calDragUpHandler);
        }

        function placeNowLine(days) {
          const grid = document.getElementById("cal-grid-inner");
          if (!grid) return;
          const now = new Date();
          const todayKey = dateKey(now);
          const dayIdx = days.findIndex((d) => dateKey(d) === todayKey);
          if (dayIdx === -1) return; // today not visible in this view
          const minutes = now.getHours() * 60 + now.getMinutes();
          const rangeStart = CAL_HOUR_START * 60;
          if (minutes < rangeStart) return; // trước 8h -> chưa vào khung hiển thị
          const top = ((minutes - rangeStart) / 60) * ROW_H;
          const cell = grid.querySelector(
            `.cal-cell[data-day="${dayIdx}"][data-hour="${CAL_HOUR_START}"]`,
          );
          if (!cell) return;
          const line = document.createElement("div");
          line.className = "now-line";
          line.style.top = top + "px";
          line.innerHTML = `<span class="now-dot"></span><span class="now-label">${fmtTime(now)}</span>`;
          cell.style.position = cell.style.position || "relative";
          cell.appendChild(line);
        }

        function renderCalendarOnly() {
          const calContainer = document.getElementById("cal-container");
          if (!calContainer) return;
          let switchHtml = `<div class="view-switch">
      <button data-action="view-day" class="${calView === "day" ? "active" : ""}">Ngày</button>
      <button data-action="view-week" class="${calView === "week" ? "active" : ""}">Tuần</button>
    </div>`;
          const { html, days } = renderCalendar();
          calContainer.innerHTML = switchHtml + html;
          attachCalEvents();
          calZCounter = 1;
          placePomodoroBreaks(days);
          placeCalendarTasks(days);
          placeEvents(days);
          placeNowLine(days);
          attachCalendarDragCreate(days);
        }

        function attachCalEvents() {
          const calContainer = document.getElementById("cal-container");
          const prev = calContainer.querySelector('[data-action="cal-prev"]');
          const next = calContainer.querySelector('[data-action="cal-next"]');
          const viewDay = calContainer.querySelector(
            '[data-action="view-day"]',
          );
          const viewWeek = calContainer.querySelector(
            '[data-action="view-week"]',
          );
          if (prev)
            prev.addEventListener("click", () => {
              if (calView === "week") weekOffset--;
              else dayOffset--;
              renderCalendarOnly();
            });
          if (next)
            next.addEventListener("click", () => {
              if (calView === "week") weekOffset++;
              else dayOffset++;
              renderCalendarOnly();
            });
          if (viewDay)
            viewDay.addEventListener("click", () => {
              calView = "day";
              renderCalendarOnly();
            });
          if (viewWeek)
            viewWeek.addEventListener("click", () => {
              calView = "week";
              renderCalendarOnly();
            });
        }

        function render() {
          const app = document.getElementById("app");
          const searchInputEl = document.getElementById("task-search-input");
          const searchHadFocus = searchInputEl === document.activeElement;
          const searchCursorPos = searchHadFocus
            ? searchInputEl.selectionStart
            : null;
          parkWorkspaceWidgets();
          const activeMeta = activeTabMeta();
          let html = `<div class="workspace-shell">
    ${workspaceTabsHtml()}
    <main class="workspace-main">
      <header class="workspace-header">
        <div>
          <p class="workspace-eyebrow">Todolist Tree</p>
          <h1 class="workspace-title">${activeMeta.label}</h1>
          <p class="workspace-subtitle">${activeMeta.description}</p>
        </div>
      </header>`;

          html += tabPanelStart("dashboard");
          html += sectionHeaderHtml("📊", "Dashboard tuần", "weekly-dashboard");
          html += `<div class="section-body" id="section-body-weekly-dashboard" style="${isSectionCollapsed("weekly-dashboard") ? "display:none;" : ""}"><div id="weekly-dashboard">${renderWeeklyDashboardHtml()}</div></div>`;
          html += `<div class="dashboard-widget-grid" id="dashboard-widget-grid"></div>`;
          html += `</section>${tabPanelStart("ideas")}`;

          {
            const ideaCount = (state.ideas || []).length;
            html += sectionHeaderHtml(
              "💡",
              `Ý tưởng${ideaCount ? ` (${ideaCount})` : ""}`,
              "ideas",
            );
          }
          html += `<div class="section-body" id="section-body-ideas" style="${isSectionCollapsed("ideas") ? "display:none;" : ""}">`;
          html += `<div class="ideas-widget">
        <div class="ideas-row">
          <input type="text" id="idea-input" class="ideas-input" placeholder="Ghi lại ý tưởng... (cách nhau bằng dấu , nếu nhiều ý)" />
          <button id="idea-add-btn" class="btn">+ Thêm</button>
        </div>
        <div class="ideas-hint">Bấm vào 1 ý tưởng để nó nhảy thẳng vào <strong>Doing</strong> — tự tạo task mới và bắt đầu tính giờ ngay.</div>
        <div class="ideas-list">`;
          if (!state.ideas || state.ideas.length === 0) {
            html += `<div class="empty">Chưa có ý tưởng nào</div>`;
          } else {
            const sortedIdeas = [...state.ideas].sort((a, b) =>
              a.text.localeCompare(b.text, "vi", { sensitivity: "base" }),
            );
            sortedIdeas.forEach((idea) => {
              html += `<div class="idea-chip">
            <span class="idea-chip-text" data-action="promote-idea" data-id="${idea.id}" title="Nhảy vào Doing" role="button" tabindex="0" aria-label="Bắt đầu làm ý tưởng ${escapeHtml(idea.text)}">💭 ${escapeHtml(idea.text)}</span>
            <button class="idea-chip-btn" data-action="promote-idea-knowledge" data-id="${idea.id}" title="Chuyển thành Kiến thức" aria-label="Chuyển ý tưởng ${escapeHtml(idea.text)} thành kiến thức">📚</button>
            <button class="idea-chip-del" data-action="delete-idea" data-id="${idea.id}" title="Xóa ý tưởng" aria-label="Xóa ý tưởng ${escapeHtml(idea.text)}">×</button>
          </div>`;
            });
          }
          html += `</div></div>`;
          html += `</div>`;
          html += `</section>${tabPanelStart("music")}`;

          const musicCount = (state.music || []).length;
          html += sectionHeaderHtml(
            "🎵",
            `Âm nhạc${musicCount ? ` (${musicCount})` : ""}`,
            "music",
          );
          html += `<div class="section-body" id="section-body-music" style="${isSectionCollapsed("music") ? "display:none;" : ""}">`;
          const musicCategories = state.musicCategories || [];
          const addMusicCategoryId = musicCategories.some(
            (category) => category.id === activeMusicCategoryId,
          )
            ? activeMusicCategoryId
            : "";
          const uncategorizedMusicCount = (state.music || []).filter(
            (item) => !item.categoryId,
          ).length;
          html += `<div class="music-widget">
        <div class="music-category-manager">
          <span class="music-category-label">Phân loại âm nhạc</span>
          <div class="music-category-row">
            <input type="text" id="music-category-input" class="music-category-input" placeholder="Tên danh mục, ví dụ: Lo-fi, Ballad..." />
            <button id="music-category-add-btn" class="btn" type="button">+ Danh mục</button>
          </div>
          <div class="music-category-chips" aria-label="Lọc theo danh mục">
            <span class="music-category-chip ${activeMusicCategoryId === "all" ? "active" : ""}">
              <button type="button" class="music-category-filter" data-action="select-music-category" data-category-id="all">Tất cả (${musicCount})</button>
            </span>
            <span class="music-category-chip ${activeMusicCategoryId === "uncategorized" ? "active" : ""}">
              <button type="button" class="music-category-filter" data-action="select-music-category" data-category-id="uncategorized">Chưa phân loại (${uncategorizedMusicCount})</button>
            </span>`;
          musicCategories.forEach((category) => {
            const count = (state.music || []).filter(
              (item) => item.categoryId === category.id,
            ).length;
            html += `<span class="music-category-chip ${activeMusicCategoryId === category.id ? "active" : ""}">
              <button type="button" class="music-category-filter" data-action="select-music-category" data-category-id="${escapeHtml(category.id)}">${escapeHtml(category.name)} (${count})</button>
              <button type="button" class="music-category-delete" data-action="delete-music-category" data-category-id="${escapeHtml(category.id)}" title="Xóa danh mục ${escapeHtml(category.name)}" aria-label="Xóa danh mục ${escapeHtml(category.name)}">×</button>
            </span>`;
          });
          html += `</div>
        </div>
        <div class="music-row">
          <input type="text" id="music-url-input" class="music-input" placeholder="Dán link YouTube (vd: https://youtu.be/...)" />
          <select id="music-add-category" class="music-category-select" aria-label="Danh mục bài nhạc mới">${musicCategoryOptions(addMusicCategoryId)}</select>
          <button id="music-add-btn" class="btn">+ Thêm</button>
        </div>
        <div class="music-list">`;
          if (!state.music || state.music.length === 0) {
            html += `<div class="empty">Chưa có bài nào trong danh sách</div>`;
          } else {
            const sortedMusic = filteredSortedMusicList();
            if (!sortedMusic.length) {
              html += `<div class="empty">Chưa có bài nào trong danh mục “${escapeHtml(activeMusicCategoryId === "uncategorized" ? "Chưa phân loại" : musicCategoryName(activeMusicCategoryId))}”</div>`;
            }
            sortedMusic.forEach((m) => {
              const isPlaying = nowPlayingMusicId === m.id;
              html += `<div class="music-item ${isPlaying ? "is-playing" : ""}">
            <div class="music-item-row" data-action="toggle-music" data-id="${m.id}" role="button" tabindex="0" aria-label="${isPlaying ? "Dừng" : "Phát"} bài ${escapeHtml(m.title)}">
              <img class="music-thumb" src="${musicThumbUrl(m.videoId)}" alt="" loading="lazy" />
              <span class="music-title">${escapeHtml(m.title)}</span>
              ${isPlaying ? `<span class="music-now-playing-badge">${musicIsPaused ? "⏸" : "▶"} đang phát</span>` : ""}
              <select class="music-item-category" data-music-category="${m.id}" aria-label="Đổi danh mục bài ${escapeHtml(m.title)}" title="${escapeHtml(musicCategoryName(m.categoryId))}">${musicCategoryOptions(m.categoryId)}</select>
              <button class="idea-chip-del music-edit-btn" data-action="edit-music-title" data-id="${m.id}" title="Sửa tiêu đề" aria-label="Sửa tiêu đề bài ${escapeHtml(m.title)}">✎</button>
              <button class="idea-chip-del music-del-btn" data-action="delete-music" data-id="${m.id}" title="Xóa khỏi danh sách" aria-label="Xóa bài ${escapeHtml(m.title)} khỏi danh sách">×</button>
            </div>
          </div>`;
            });
          }
          html += `</div></div>`;
          html += `</div>`;
          html += `</section>${tabPanelStart("tasks")}`;
          html += `<div class="file-bar">
      <button class="file-btn" id="export-btn">⬇ Xuất file JSON</button>
      <label class="file-btn" style="cursor:pointer;">⬆ Nhập file JSON
        <input type="file" id="import-input" accept="application/json" style="display:none;" />
      </label>
      <button class="file-btn" id="install-app-btn" style="${deferredInstallPrompt ? "" : "display:none;"}">📲 Cài đặt ứng dụng</button>
      <span class="file-note">Dữ liệu được tự động lưu lên Firebase (Firestore) sau mỗi lần thêm/sửa/xoá. Dùng nút trên nếu cần lấy ra 1 file .json thật để mang sang ứng dụng khác.</span>
      <span class="sr-only">Phím tắt: Control Alt N tạo task mới, Control Alt F tìm kiếm, Control Alt P chuyển việc đang làm sang Pending, Control Alt D hoàn thành việc đang làm. Khi focus vào task, Alt Shift mũi tên phải hoặc trái để thụt lề hay đưa task ra cấp trên.</span>
    </div>`;

          html += `<div class="task-search-row">
      <input type="text" id="task-search-input" class="task-search-input" placeholder="🔍 Tìm kiếm task, kiến thức..." value="${escapeHtml(searchQuery)}" />
      ${searchQuery ? `<button type="button" class="task-search-clear" id="task-search-clear-btn" title="Xóa tìm kiếm" aria-label="Xóa tìm kiếm">×</button>` : ""}
    </div>`;

          html += `<div class="show-done-toggle-row">
      <button type="button" class="btn-show-done" data-action="toggle-show-done">${state.showCompletedTasks ? "🙈 Ẩn việc đã hoàn thành" : "👁 Hiện việc đã hoàn thành"}</button>
    </div>`;

          html += sectionHeaderHtml(
            "📝",
            "Task & kiến thức",
            "tasks-task",
            "",
            "task",
          );
          html += rootAddFormHtml("task");
          html += `<div class="section-body" id="section-body-tasks-task" style="${isSectionCollapsed("tasks-task") ? "display:none;" : ""}">`;
          {
            const showTodayTask =
              state.todayTask &&
              (!searchQuery || nodeMatchesSearch(state.todayTask, searchQuery));
            const taskItems = state.tasks.filter(
              (n) =>
                (state.showCompletedTasks || n.status !== "done") &&
                (!searchQuery || nodeMatchesSearch(n, searchQuery)),
            );
            if (showTodayTask) {
              html += `<div id="today-pomodoro-slot" class="today-pomodoro-slot" aria-label="Chu trình Pomodoro hôm nay"></div>`;
              html += renderNode(state.todayTask, 0, "");
            }
            if (taskItems.length === 0 && !showTodayTask)
              html += `<div class="empty">${searchQuery ? "Không tìm thấy task nào khớp" : "Chưa có nhiệm vụ nào"}</div>`;
            else
              taskItems.forEach((n, i) => {
                html += renderNode(n, 0, `${i + 1}`);
              });
          }
          html += `</div>`;
          html += `</section>${tabPanelStart("history")}`;

          html += sectionHeaderHtml("🗄️", "Lịch sử hoàn thành", "archive");
          html += `<div class="section-body" id="section-body-archive" style="${isSectionCollapsed("archive") ? "display:none;" : ""}">`;
          {
            const archiveDates = Object.keys(state.completedArchive || {})
              .filter((dk) => (state.completedArchive[dk] || []).length > 0)
              .sort((a, b) => b.localeCompare(a));
            if (archiveDates.length === 0) {
              html += `<div class="empty">Chưa có việc nào được hoàn thành</div>`;
            } else {
              archiveDates.forEach((dk) => {
                const items = [...state.completedArchive[dk]].sort((a, b) => {
                  const ak = a.endTime || a.time || "";
                  const bk = b.endTime || b.time || "";
                  return ak.localeCompare(bk);
                });
                const isCollapsed = !!(state.collapsedArchive || {})[dk];
                html += `<div class="archive-date-group">
              <div class="archive-date-header" data-action="toggle-archive-date" data-date="${dk}" role="button" tabindex="0" aria-expanded="${!isCollapsed}" aria-label="${isCollapsed ? "Mở rộng" : "Thu gọn"} lịch sử ngày ${formatArchiveDateTitle(dk)}">
                <span class="archive-toggle-icon">${isCollapsed ? "+" : "−"}</span>
                <span class="archive-date-title">${formatArchiveDateTitle(dk)}</span>
                <span class="pill-count">${items.length}</span>
              </div>
              <div class="archive-date-list" style="${isCollapsed ? "display:none;" : ""}">
                ${items
                  .map(
                    (it) => `
                  <div class="archive-item">
                    <span class="archive-item-time">${formatArchiveItemLabel(it)}</span>
                    <span class="archive-item-text">${escapeHtml(it.text)}</span>
                    <button class="btn btn-del" data-action="del-archive-item" data-date="${dk}" data-id="${it.id}">Xóa</button>
                  </div>`,
                  )
                  .join("")}
              </div>
            </div>`;
              });
            }
          }
          html += `</div>`;
          html += `</section>${tabPanelStart("trash")}`;

          {
            const trashCount = (state.trash || []).length;
            html += sectionHeaderHtml(
              "🗑️",
              `Thùng rác${trashCount ? ` (${trashCount})` : ""}`,
              "trash",
            );
          }
          html += `<div class="section-body" id="section-body-trash" style="${isSectionCollapsed("trash") ? "display:none;" : ""}">`;
          if (!state.trash || state.trash.length === 0) {
            html += `<div class="empty">Thùng rác trống</div>`;
          } else {
            html += `<div class="trash-toolbar">
          <button type="button" class="btn-show-done" id="btn-empty-trash">🗑️ Dọn sạch thùng rác</button>
        </div>`;
            html += `<div class="trash-list">`;
            state.trash.forEach((t) => {
              html += `<div class="trash-item">
            <div class="trash-item-info">
              <span class="trash-item-text">${escapeHtml(t.node.text)}</span>
              <span class="trash-item-time">Đã xoá lúc ${formatTrashTime(t.deletedAt)}</span>
            </div>
            <div class="trash-item-actions">
              <button class="btn btn-add" data-action="restore-trash" data-id="${t.id}">↩ Khôi phục</button>
              <button class="btn btn-del" data-action="del-trash-forever" data-id="${t.id}">Xóa vĩnh viễn</button>
            </div>
          </div>`;
            });
            html += `</div>`;
          }
          html += `</div>`;
          html += `</section>${tabPanelStart("finance")}`;

          html += sectionHeaderHtml("💰", "Quản lý tiền", "money");
          html += `<div class="section-body" id="section-body-money" style="${isSectionCollapsed("money") ? "display:none;" : ""}">`;
          html += renderMoneySectionHtml();
          html += `</div>`;
          html += `</section>${tabPanelStart("calendar")}`;

          html += sectionHeaderHtml("📆", "Lịch", "calendar");
          html += `<div class="section-body" id="section-body-calendar" style="${isSectionCollapsed("calendar") ? "display:none;" : ""}">`;
          html += `<div class="cal-hint">Kéo trên lịch để tạo việc mới. Có thể chọn lặp lại theo các thứ trong tuần.</div>`;
          html += `<div class="calendar-widget-slot" id="calendar-widget-slot"></div>`;
          html += `<div id="cal-container"></div>`;
          html += `</div>`;
          html += `</section></main></div>`;

          app.innerHTML = html;
          mountWorkspaceWidgets();
          renderPomodoro();
          attach();
          renderCalendarOnly();
          renderMiniTimeline();
          renderCurrentDoingWidget();
          if (searchHadFocus) {
            const newSearchInput = document.getElementById("task-search-input");
            if (newSearchInput) {
              newSearchInput.focus();
              if (searchCursorPos !== null)
                newSearchInput.setSelectionRange(
                  searchCursorPos,
                  searchCursorPos,
                );
            }
          }
        }

        function attach() {
          const app = document.getElementById("app");

          const tabButtons = Array.from(
            app.querySelectorAll('[data-action="select-tab"]'),
          );
          tabButtons.forEach((button, index) => {
            button.addEventListener("click", () => setActiveTab(button.dataset.tab));
            button.addEventListener("keydown", (e) => {
              let nextIndex = null;
              if (e.key === "ArrowDown" || e.key === "ArrowRight")
                nextIndex = (index + 1) % tabButtons.length;
              if (e.key === "ArrowUp" || e.key === "ArrowLeft")
                nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
              if (e.key === "Home") nextIndex = 0;
              if (e.key === "End") nextIndex = tabButtons.length - 1;
              if (nextIndex === null) return;
              e.preventDefault();
              setActiveTab(tabButtons[nextIndex].dataset.tab);
            });
          });

          const topInput = document.getElementById("top-input");
          if (topInput) {
            const doTopAdd = () => {
              if (topInput.value.trim()) activeTab = "tasks";
              addTopLevel(topInput.value);
              requestAnimationFrame(() => {
                const i = document.getElementById("top-input");
                if (i) i.focus();
              });
            };
            document
              .getElementById("top-add-btn")
              ?.addEventListener("click", doTopAdd);
            topInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doTopAdd();
            });
          }

          const voiceTopBtn = document.getElementById("voice-top-btn");
          if (voiceTopBtn) {
            if (!isSpeechSupported()) {
              voiceTopBtn.style.opacity = "0.4";
              voiceTopBtn.title =
                "Trình duyệt không hỗ trợ nhận dạng giọng nói";
            }
            voiceTopBtn.addEventListener("click", () => {
              startVoiceCapture(voiceTopBtn, (text) => {
                activeTab = "tasks";
                addTopLevel(text);
                showToast('Đã tạo việc: "' + text + '"');
              });
            });
          }

          app.querySelectorAll('[data-action="toggle-section"]').forEach((b) =>
            b.addEventListener("click", () => toggleSection(b.dataset.key)),
          );
          app.querySelectorAll('[data-action="toggle-root-add"]').forEach((b) =>
            b.addEventListener("click", () => toggleRootAdd(b.dataset.kind)),
          );
          const rootAddInput = document.getElementById("root-add-input");
          const rootAddButton = app.querySelector('[data-action="confirm-root-add"]');
          if (rootAddInput && rootAddButton) {
            const submitRootAdd = () =>
              addRootFromPanel(rootAddButton.dataset.kind, rootAddInput.value);
            rootAddButton.addEventListener("click", submitRootAdd);
            rootAddInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") submitRootAdd();
              if (e.key === "Escape") toggleRootAdd(rootAddButton.dataset.kind);
            });
          }

          const taskSearchInput = document.getElementById("task-search-input");
          if (taskSearchInput) {
            taskSearchInput.addEventListener("input", () => {
              searchQuery = taskSearchInput.value;
              render();
            });
          }
          const taskSearchClearBtn = document.getElementById(
            "task-search-clear-btn",
          );
          if (taskSearchClearBtn) {
            taskSearchClearBtn.addEventListener("click", () => {
              searchQuery = "";
              render();
            });
          }

          app
            .querySelectorAll('[data-action="toggle-show-done"]')
            .forEach((b) =>
              b.addEventListener("click", () => toggleShowCompletedTasks()),
            );

          app.querySelectorAll('[data-action="set-due-date"]').forEach((input) => {
            input.addEventListener("mousedown", (e) => e.stopPropagation());
            input.addEventListener("click", (e) => e.stopPropagation());
            input.addEventListener("change", () =>
              setDueDate(input.dataset.id, input.value),
            );
          });

          // ---------- Ý tưởng ----------
          const ideaInput = document.getElementById("idea-input");
          const ideaAddBtn = document.getElementById("idea-add-btn");
          if (ideaAddBtn) {
            const doAddIdea = () => {
              addIdea(ideaInput.value);
            };
            ideaAddBtn.addEventListener("click", doAddIdea);
            ideaInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doAddIdea();
            });
          }
          app.querySelectorAll('[data-action="promote-idea"]').forEach((el) => {
            const promote = () => promoteIdeaToDoing(el.dataset.id);
            el.addEventListener("click", promote);
            el.addEventListener("keydown", (e) => {
              if (e.target !== el) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                promote();
              }
            });
          });
          app
            .querySelectorAll('[data-action="promote-idea-knowledge"]')
            .forEach((btn) =>
              btn.addEventListener("click", (e) => {
                e.stopPropagation();
                promoteIdeaToKnowledge(btn.dataset.id);
              }),
            );
          app.querySelectorAll('[data-action="delete-idea"]').forEach((btn) =>
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              deleteIdea(btn.dataset.id);
            }),
          );

          // ---------- Âm nhạc ----------
          const musicUrlInput = document.getElementById("music-url-input");
          const musicAddBtn = document.getElementById("music-add-btn");
          const musicAddCategory = document.getElementById("music-add-category");
          if (musicAddBtn) {
            const doAddMusic = () => {
              const val = musicUrlInput.value;
              musicUrlInput.value = "";
              addMusicByUrl(val, musicAddCategory ? musicAddCategory.value : "");
            };
            musicAddBtn.addEventListener("click", doAddMusic);
            musicUrlInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doAddMusic();
            });
          }
          const musicCategoryInput = document.getElementById("music-category-input");
          const musicCategoryAddBtn = document.getElementById(
            "music-category-add-btn",
          );
          if (musicCategoryInput && musicCategoryAddBtn) {
            const doAddMusicCategory = () => {
              const name = musicCategoryInput.value;
              musicCategoryInput.value = "";
              addMusicCategory(name);
            };
            musicCategoryAddBtn.addEventListener("click", doAddMusicCategory);
            musicCategoryInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doAddMusicCategory();
            });
          }
          app
            .querySelectorAll('[data-action="select-music-category"]')
            .forEach((btn) =>
              btn.addEventListener("click", () => {
                activeMusicCategoryId = btn.dataset.categoryId;
                render();
              }),
            );
          app
            .querySelectorAll('[data-action="delete-music-category"]')
            .forEach((btn) =>
              btn.addEventListener("click", () => {
                const category = (state.musicCategories || []).find(
                  (item) => item.id === btn.dataset.categoryId,
                );
                if (
                  category &&
                  window.confirm(
                    `Xóa danh mục “${category.name}”? Các bài trong danh mục sẽ chuyển về Chưa phân loại.`,
                  )
                ) {
                  deleteMusicCategory(btn.dataset.categoryId);
                }
              }),
            );
          app.querySelectorAll('[data-action="toggle-music"]').forEach((el) => {
            const toggle = (e) => {
              if (
                e.target.closest(
                  '[data-action="delete-music"], [data-action="edit-music-title"], [data-music-category]',
                )
              )
                return;
              toggleMusicPlayer(el.dataset.id);
            };
            el.addEventListener("click", toggle);
            el.addEventListener("keydown", (e) => {
              if (e.target !== el) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleMusicPlayer(el.dataset.id);
              }
            });
          });
          app.querySelectorAll("[data-music-category]").forEach((select) => {
            select.addEventListener("click", (e) => e.stopPropagation());
            select.addEventListener("change", () =>
              setMusicCategory(select.dataset.musicCategory, select.value),
            );
          });
          app
            .querySelectorAll('[data-action="edit-music-title"]')
            .forEach((btn) =>
              btn.addEventListener("click", (e) => {
                e.stopPropagation();
                renameMusicItem(btn.dataset.id);
              }),
            );
          app.querySelectorAll('[data-action="delete-music"]').forEach((btn) =>
            btn.addEventListener("click", (e) => {
              e.stopPropagation();
              deleteMusicItem(btn.dataset.id);
            }),
          );

          // ---------- Quản lý tiền ----------
          const moneyPrevBtn = app.querySelector(
            '[data-action="money-month-prev"]',
          );
          const moneyNextBtn = app.querySelector(
            '[data-action="money-month-next"]',
          );
          if (moneyPrevBtn)
            moneyPrevBtn.addEventListener("click", () => {
              moneyViewMonth = shiftMonthKey(moneyViewMonth, -1);
              render();
            });
          if (moneyNextBtn)
            moneyNextBtn.addEventListener("click", () => {
              moneyViewMonth = shiftMonthKey(moneyViewMonth, 1);
              render();
            });

          const moneyBalanceInput = document.getElementById(
            "money-balance-input",
          );
          const moneyChiInput = document.getElementById("money-chi-input");
          const moneySaveEntryBtn = document.getElementById(
            "money-save-entry-btn",
          );
          if (moneySaveEntryBtn) {
            const doSaveEntry = () =>
              saveMoneyEntry(
                moneyViewMonth,
                moneyBalanceInput.value,
                moneyChiInput.value,
              );
            moneySaveEntryBtn.addEventListener("click", doSaveEntry);
            moneyBalanceInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doSaveEntry();
            });
            moneyChiInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") doSaveEntry();
            });
          }

          app
            .querySelectorAll('[data-action="money-select-month"]')
            .forEach((row) =>
              row.addEventListener("click", (e) => {
                if (e.target.closest('[data-action="del-money-entry"]'))
                  return;
                moneyViewMonth = row.dataset.month;
                render();
              }),
            );

          app
            .querySelectorAll('[data-action="del-money-entry"]')
            .forEach((b) =>
              b.addEventListener("click", (e) => {
                e.stopPropagation();
                deleteMoneyEntry(b.dataset.month);
              }),
            );

          app.querySelectorAll('[data-action="voice-child"]').forEach((btn) => {
            if (!isSpeechSupported()) {
              btn.style.opacity = "0.4";
              btn.title = "Trình duyệt không hỗ trợ nhận dạng giọng nói";
            }
            btn.addEventListener("click", () => {
              const id = btn.dataset.id;
              startVoiceCapture(btn, (text) => {
                addChild(id, text);
                showToast('Đã thêm việc con: "' + text + '"');
              });
            });
          });

          document
            .getElementById("export-btn")
            ?.addEventListener("click", () => exportJsonFile(false));
          document
            .getElementById("import-input")
            ?.addEventListener("change", (e) => {
              if (e.target.files && e.target.files[0])
                importJsonFile(e.target.files[0]);
            });

          const installBtn = document.getElementById("install-app-btn");
          if (installBtn) {
            installBtn.addEventListener("click", async () => {
              if (!deferredInstallPrompt) return;
              deferredInstallPrompt.prompt();
              try {
                await deferredInstallPrompt.userChoice;
              } catch (e) {}
              deferredInstallPrompt = null;
              render();
            });
          }

          app.querySelectorAll('[data-action="toggle-archive-date"]').forEach((el) => {
            const toggle = () => toggleArchiveDate(el.dataset.date);
            el.addEventListener("click", toggle);
            el.addEventListener("keydown", (e) => {
              if (e.target !== el) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggle();
              }
            });
          });
          app
            .querySelectorAll('[data-action="del-archive-item"]')
            .forEach((btn) =>
              btn.addEventListener("click", () =>
                deleteArchiveItem(btn.dataset.date, btn.dataset.id),
              ),
            );

          app
            .querySelectorAll('[data-action="restore-trash"]')
            .forEach((btn) =>
              btn.addEventListener("click", () =>
                restoreFromTrash(btn.dataset.id),
              ),
            );
          app
            .querySelectorAll('[data-action="del-trash-forever"]')
            .forEach((btn) =>
              btn.addEventListener("click", () =>
                permanentlyDeleteTrashItem(btn.dataset.id),
              ),
            );
          const emptyTrashBtn = document.getElementById("btn-empty-trash");
          if (emptyTrashBtn)
            emptyTrashBtn.addEventListener("click", () => emptyTrash());

          app
            .querySelectorAll('[data-action="collapse"]')
            .forEach((b) =>
              b.addEventListener("click", () => toggleCollapse(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="toggle-node-type"]')
            .forEach((b) =>
              b.addEventListener("click", () => toggleNodeKind(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="focus-toggle"]')
            .forEach((cb) =>
              cb.addEventListener("change", () =>
                toggleFocusMode(cb.dataset.id, cb.checked),
              ),
            );
          app
            .querySelectorAll('[data-action="doing"]')
            .forEach((b) =>
              b.addEventListener("click", () => setDoing(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="pending"]')
            .forEach((b) =>
              b.addEventListener("click", () => setPending(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="move-tomorrow"]')
            .forEach((b) =>
              b.addEventListener("click", () => moveTomorrow(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="done"]')
            .forEach((b) =>
              b.addEventListener("click", () => setDone(b.dataset.id)),
            );
          app
            .querySelectorAll('[data-action="delete"]')
            .forEach((b) =>
              b.addEventListener("click", () => deleteNode(b.dataset.id)),
            );

          app.querySelectorAll("[data-edit]").forEach((el) => {
            el.addEventListener("click", (e) => {
              const id = el.dataset.edit;
              const n = findNodeAny(id);
              // Xác định vị trí con trỏ đúng theo điểm vừa click, trước khi
              // thay nội dung bằng ô input (nếu không thì luôn nhảy về cuối)
              let caretPos = n.text.length;
              try {
                let range = null;
                if (document.caretPositionFromPoint) {
                  const pos = document.caretPositionFromPoint(
                    e.clientX,
                    e.clientY,
                  );
                  if (pos && pos.offsetNode) {
                    range = document.createRange();
                    range.setStart(pos.offsetNode, pos.offset);
                  }
                } else if (document.caretRangeFromPoint) {
                  range = document.caretRangeFromPoint(e.clientX, e.clientY);
                }
                if (range) {
                  const preRange = document.createRange();
                  preRange.selectNodeContents(el);
                  preRange.setEnd(range.startContainer, range.startOffset);
                  caretPos = preRange.toString().length;
                }
              } catch (err) {}
              el.innerHTML = `<input type="text" value="${escapeHtml(n.text)}" />`;
              const input = el.querySelector("input");
              input.focus();
              const clamped = Math.max(
                0,
                Math.min(caretPos, input.value.length),
              );
              input.setSelectionRange(clamped, clamped);
              const commit = () => editText(id, input.value);
              input.addEventListener("blur", commit);
              input.addEventListener("keydown", (e) => {
                if (e.key === "Enter") commit();
                if (e.key === "Escape") render();
              });
            });
            el.addEventListener("keydown", (e) => {
              if (e.target !== el) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                el.click();
              }
            });
          });

          app.querySelectorAll('[data-action="add-child"]').forEach((btn) => {
            btn.addEventListener("click", () => {
              const id = btn.dataset.id;
              const row = app.querySelector(`[data-input-for="${id}"]`);
              if (row) {
                const visible = row.style.display !== "none";
                app
                  .querySelectorAll(".child-input-row")
                  .forEach((r) => (r.style.display = "none"));
                row.style.display = visible ? "none" : "flex";
                if (!visible) {
                  const inp = row.querySelector("input");
                  if (inp) inp.focus();
                }
              }
            });
          });

          app.querySelectorAll('[data-action="toggle-note"]').forEach((btn) => {
            btn.addEventListener("click", () => {
              const id = btn.dataset.id;
              const wrap = app.querySelector(`[data-note-wrap-for="${id}"]`);
              if (!wrap) return;
              const visible = wrap.style.display !== "none";
              wrap.style.display = visible ? "none" : "block";
              btn.classList.toggle("active", !visible);
              btn.setAttribute("aria-expanded", String(!visible));
              if (!visible) {
                const ed = wrap.querySelector("[data-note-editor]");
                if (ed) ed.focus();
              }
            });
          });

          app.querySelectorAll("[data-note-editor]").forEach((ed) => {
            const id = ed.dataset.noteEditor;
            const saveAndRemember = () => {
              rememberNoteSelection(id, ed);
              saveNodeNote(id, ed.innerHTML);
            };
            ed.addEventListener("input", saveAndRemember);
            ed.addEventListener("mouseup", () => rememberNoteSelection(id, ed));
            ed.addEventListener("keyup", () => rememberNoteSelection(id, ed));
            ed.addEventListener("focus", () => rememberNoteSelection(id, ed));
            ed.addEventListener("blur", () => saveNodeNote(id, ed.innerHTML));
          });

          app.querySelectorAll("[data-note-source]").forEach((source) => {
            const id = source.dataset.noteSource;
            source.addEventListener("input", () => saveNodeNote(id, source.value));
            source.addEventListener("blur", () => saveNodeNote(id, source.value));
          });

          app.querySelectorAll("[data-note-cmd]").forEach((btn) => {
            btn.addEventListener("mousedown", (e) => e.preventDefault()); // giữ focus/selection trong editor
            btn.addEventListener("click", () => {
              const id = btn.dataset.id;
              applyNoteCommand(id, btn.dataset.noteCmd);
            });
          });

          app.querySelectorAll("[data-note-color]").forEach((input) => {
            input.addEventListener("input", () => {
              applyNoteCommand(input.dataset.noteColor, "foreColor", input.value);
            });
          });

          app.querySelectorAll("[data-note-highlight]").forEach((input) => {
            input.addEventListener("input", () => {
              applyNoteCommand(input.dataset.noteHighlight, "backColor", input.value);
            });
          });

          app.querySelectorAll("[data-note-font-size]").forEach((select) => {
            select.addEventListener("change", () => {
              if (!select.value) return;
              applyNoteCommand(select.dataset.noteFontSize, "fontSize", select.value);
              select.value = "";
            });
          });

          app.querySelectorAll("[data-note-action]").forEach((btn) => {
            btn.addEventListener("mousedown", (e) => {
              if (btn.dataset.noteAction !== "toggle-source") e.preventDefault();
            });
            btn.addEventListener("click", () => {
              const id = btn.dataset.id;
              if (btn.dataset.noteAction === "toggle-source") toggleNoteSource(id);
              if (btn.dataset.noteAction === "insert-link") insertNoteLink(id);
              if (btn.dataset.noteAction === "insert-image-url") insertNoteImageUrl(id);
              if (btn.dataset.noteAction === "insert-table") insertNoteTable(id);
            });
          });

          app.querySelectorAll("[data-note-image]").forEach((input) => {
            input.addEventListener("change", () => {
              const id = input.dataset.noteImage;
              const file = input.files && input.files[0];
              if (!file) return;
              if (file.size > 8 * 1024 * 1024) {
                showToast("Ảnh quá lớn (>8MB), chọn ảnh nhỏ hơn nhé");
                input.value = "";
                return;
              }
              compressImageFile(file, 1000, 0.72)
                .then((dataUrl) => {
                  const ed = app.querySelector(`[data-note-editor="${id}"]`);
                  if (!ed) return;
                  // Cảnh báo nếu ảnh (sau khi nén) vẫn có nguy cơ làm dữ liệu
                  // vượt giới hạn 1MB/tài liệu của Firestore.
                  if (dataUrl.length > 700 * 1024) {
                    showToast(
                      "Ảnh vẫn khá nặng sau khi nén, có thể không lưu lên Firebase được",
                    );
                  }
                  insertHtmlIntoNote(
                    id,
                    `<img src="${dataUrl}" alt="Ảnh trong ghi chú" loading="lazy" />`,
                  );
                })
                .catch(() => {
                  showToast("Không đọc được ảnh, thử ảnh khác nhé");
                });
              input.value = "";
            });
          });

          app
            .querySelectorAll('[data-action="confirm-add-child"]')
            .forEach((btn) => {
              btn.addEventListener("click", () => {
                const id = btn.dataset.id;
                const input = app.querySelector(`[data-child-input="${id}"]`);
                if (input) addChild(id, input.value);
              });
            });

          app.querySelectorAll("[data-child-input]").forEach((input) => {
            input.addEventListener("keydown", (e) => {
              if (e.key === "Enter")
                addChild(input.dataset.childInput, input.value);
            });
          });

          // drag & drop -> nest dragged task as child of drop target
          app.querySelectorAll(".row").forEach((rowEl) => {
            rowEl.addEventListener("keydown", (e) => {
              if (e.target !== rowEl || !e.altKey || !e.shiftKey) return;
              if (e.key === "ArrowRight") {
                e.preventDefault();
                indentTask(rowEl.dataset.rowId);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                outdentTask(rowEl.dataset.rowId);
              }
            });
            rowEl.addEventListener("dragstart", (e) => {
              dragInfo = rowEl.dataset.rowId;
              rowEl.classList.add("dragging");
              e.dataTransfer.effectAllowed = "move";
            });
            rowEl.addEventListener("dragend", () => {
              rowEl.classList.remove("dragging");
              app
                .querySelectorAll(".row.drag-over-child")
                .forEach((r) => r.classList.remove("drag-over-child"));
            });
            rowEl.addEventListener("dragover", (e) => {
              e.preventDefault();
              rowEl.classList.add("drag-over-child");
            });
            rowEl.addEventListener("dragleave", () =>
              rowEl.classList.remove("drag-over-child"),
            );
            rowEl.addEventListener("drop", (e) => {
              e.preventDefault();
              rowEl.classList.remove("drag-over-child");
              if (dragInfo && dragInfo !== rowEl.dataset.rowId)
                makeChild(dragInfo, rowEl.dataset.rowId);
              dragInfo = null;
            });
          });
        }

        // ---------- phím tắt: gõ "p1" -> Pending, "d1" -> Xong (cho việc đang làm) ----------
        (function setupDoingShortcuts() {
          let keyBuffer = "";
          let bufferTimer = null;

          function resetBuffer() {
            keyBuffer = "";
            if (bufferTimer) {
              clearTimeout(bufferTimer);
              bufferTimer = null;
            }
          }

          document.addEventListener("keydown", (e) => {
            const target = e.target;
            const isTyping =
              target &&
              (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable);
            if (isTyping) {
              resetBuffer();
              return;
            }
            if (e.key === "Escape" && document.getElementById("cal-popup")) {
              e.preventDefault();
              closeCalPopup();
              return;
            }
            if (e.altKey && e.ctrlKey && !e.metaKey) {
              const shortcut = e.key.toLowerCase();
              if (shortcut === "n") {
                e.preventDefault();
                if (activeTab !== "tasks") activeTab = "tasks";
                toggleRootAdd("task");
                return;
              }
              if (shortcut === "f") {
                e.preventDefault();
                document.getElementById("task-search-input")?.focus();
                return;
              }
              if (shortcut === "p" || shortcut === "d") {
                const current = findCurrentDoingNode();
                if (!current) {
                  showToast("Chưa có task nào đang Doing");
                } else if (shortcut === "p") {
                  setPending(current.id);
                } else {
                  setDone(current.id);
                }
                e.preventDefault();
                return;
              }
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const key = e.key.toLowerCase();
            if (!/^[a-z0-9]$/.test(key)) return;

            keyBuffer = (keyBuffer + key).slice(-2);
            if (bufferTimer) clearTimeout(bufferTimer);
            bufferTimer = setTimeout(resetBuffer, 800);

            if (keyBuffer === "p1" || keyBuffer === "d1") {
              const n = findCurrentDoingNode();
              if (n) {
                if (keyBuffer === "p1") setPending(n.id);
                else setDone(n.id);
              }
              resetBuffer();
            }
          });
        })();

        (function setupMusicBarControls() {
          const prevBtn = document.getElementById("music-bar-prev");
          const nextBtn = document.getElementById("music-bar-next");
          const playPauseBtn = document.getElementById("music-bar-playpause");
          const expandBtn = document.getElementById("music-bar-expand");
          const closeBtn = document.getElementById("music-bar-close");
          if (prevBtn) prevBtn.addEventListener("click", () => playAdjacentTrack(-1));
          if (nextBtn) nextBtn.addEventListener("click", () => playAdjacentTrack(1));
          if (playPauseBtn)
            playPauseBtn.addEventListener("click", () => toggleMusicPlayPause());
          if (expandBtn)
            expandBtn.addEventListener("click", () => toggleMusicPlayerExpanded());
          if (closeBtn)
            closeBtn.addEventListener("click", () => {
              stopMusicPlayback();
              render();
            });
        })();

        // Haravan phục vụ asset qua CDN; không đăng ký service worker từ theme
        // vì service worker yêu cầu tệp cùng origin với storefront.

        (async function init() {
          await loadState();
          ensureDayTasks();
          render();
          startTicking();
          startPomodoroTicking();
        })();
      })();
