/* ============================================================================
   Clotho — Multi-Language i18n Engine (zh-CN / zh-TW / en / ja)
   Zero dependencies · Reversible DOM translation · LocalStorage + Backend sync
   ============================================================================ */
window.ClothoI18n = (() => {
  const STORAGE_KEY = "clotho_lang";
  const SUPPORTED_LANGS = ["zh-CN", "zh-TW", "en", "ja"];
  const LANG_META = {
    "zh-CN": { code: "zh-CN", label: "简体中文", shortLabel: "简中", htmlLang: "zh-CN" },
    "zh-TW": { code: "zh-TW", label: "繁體中文", shortLabel: "繁中", htmlLang: "zh-TW" },
    en: { code: "en", label: "English", shortLabel: "EN", htmlLang: "en" },
    ja: { code: "ja", label: "日本語", shortLabel: "日本語", htmlLang: "ja" },
  };

  function detectInitialLang() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && SUPPORTED_LANGS.includes(saved)) return saved;
    } catch {
      // ignore
    }
    const nav = String((navigator && navigator.language) || "zh-CN").toLowerCase();
    if (nav.startsWith("zh-tw") || nav.startsWith("zh-hk") || nav.startsWith("zh-hant")) return "zh-TW";
    if (nav.startsWith("ja")) return "ja";
    if (nav.startsWith("en")) return "en";
    return "zh-CN";
  }

  let currentLang = detectInitialLang();
  const listeners = new Set();
  const origTextMap = new WeakMap();
  const origAttrMap = new WeakMap();
  let observer = null;
  let rafQueued = false;
  const pendingNodes = new Set();

  // Key-based translations (explicit t(key) calls)
  const DICT = {
    "app.title": {
      "zh-CN": "Clotho — 把想法，织进每一天的日程",
      "zh-TW": "Clotho — 把想法，織進每一天的日程",
      en: "Clotho — Weave your ideas into every day",
      ja: "Clotho — アイデアを、毎日のスケジュールへ織り込む",
    },
    "app.slogan": {
      "zh-CN": "把想法，织进每一天的日程。",
      "zh-TW": "把想法，織進每一天的日程。",
      en: "Weave your ideas into every day.",
      ja: "アイデアを、毎日のスケジュールへ織り込む。",
    },
    "toc.title": {
      "zh-CN": "本页目录",
      "zh-TW": "本頁目錄",
      en: "On This Page",
      ja: "目次",
    },
    "toc.drafts": {
      "zh-CN": "草案目录",
      "zh-TW": "草案目錄",
      en: "Draft Outline",
      ja: "草案の目次",
    },
    "toc.goals": {
      "zh-CN": "OKR 目录",
      "zh-TW": "OKR 目錄",
      en: "OKR Outline",
      ja: "OKR 目次",
    },
    "toc.reviews": {
      "zh-CN": "复盘目录",
      "zh-TW": "復盤目錄",
      en: "Review Outline",
      ja: "振り返り目次",
    },
    "common.save": {
      "zh-CN": "保存",
      "zh-TW": "儲存",
      en: "Save",
      ja: "保存",
    },
    "common.saving": {
      "zh-CN": "保存中…",
      "zh-TW": "儲存中…",
      en: "Saving…",
      ja: "保存中…",
    },
    "common.cancel": {
      "zh-CN": "取消",
      "zh-TW": "取消",
      en: "Cancel",
      ja: "キャンセル",
    },
    "common.close": {
      "zh-CN": "关闭",
      "zh-TW": "關閉",
      en: "Close",
      ja: "閉じる",
    },
    "common.configured": {
      "zh-CN": "已配置",
      "zh-TW": "已設定",
      en: "Ready",
      ja: "設定済",
    },
    "common.unconfigured": {
      "zh-CN": "未配置",
      "zh-TW": "未設定",
      en: "Not set",
      ja: "未設定",
    },
    "task.syncLabel": {
      "zh-CN": "保存后同步到第三方应用",
      "zh-TW": "儲存後同步至第三方應用",
      en: "Sync to third-party apps after saving",
      ja: "保存後に外部アプリへ同期",
    },
    "task.syncTip": {
      "zh-CN": "可点选已配置的第三方应用；灰色选项表示尚未在「系统设置 → 生态联动」中完成配置",
      "zh-TW": "可點選已設定的第三方應用；灰色選項表示尚未在「系統設定 → 生態聯動」中完成設定",
      en: "Select any configured integration. Grayed-out apps must be configured in Settings → Integrations first.",
      ja: "設定済みの連携アプリを選択できます。グレー表示の項目は「システム設定 → 外部連携」で先に設定してください。",
    },
    "task.syncNeedConfig": {
      "zh-CN": "未配置：请先前往「系统设置 → 生态联动」完成连接配置",
      "zh-TW": "未設定：請先前往「系統設定 → 生態聯動」完成連線設定",
      en: "Not configured: set it up in Settings → Integrations first",
      ja: "未設定：「システム設定 → 外部連携」で先に連携設定を行ってください",
    },
    "task.syncAppNotion": {
      "zh-CN": "Notion",
      "zh-TW": "Notion",
      en: "Notion",
      ja: "Notion",
    },
    "task.syncAppObsidian": {
      "zh-CN": "Obsidian",
      "zh-TW": "Obsidian",
      en: "Obsidian",
      ja: "Obsidian",
    },
    "task.syncAppApple": {
      "zh-CN": "苹果日历",
      "zh-TW": "Apple 行事曆",
      en: "Apple Calendar",
      ja: "Apple カレンダー",
    },
    "settings.langTitle": {
      "zh-CN": "界面语言",
      "zh-TW": "介面語言",
      en: "Interface Language",
      ja: "表示言語",
    },
    "settings.langTip": {
      "zh-CN": "支持简体中文、繁体中文、English 与日本語，切换后立即生效并同步至账号配置",
      "zh-TW": "支援簡體中文、繁體中文、English 與日本語，切換後立即生效並同步至帳號設定",
      en: "Supports Simplified Chinese, Traditional Chinese, English, and Japanese. Changes apply immediately and sync to your account.",
      ja: "簡体字中国語・繁体字中国語・英語・日本語に対応。切り替えると即時反映され、アカウント設定に保存されます。",
    },
  };

  // Exact UI Phrase Map (zh-CN -> [zh-TW, en, ja])
  const PHRASE_MAP = {
    // Brand & Auth
    "把想法，织进每一天的日程。": ["把想法，織進每一天的日程。", "Weave your ideas into every day.", "アイデアを、毎日のスケジュールへ織り込む。"],
    "把想法，织进每一天的日程": ["把想法，織進每一天的日程", "Weave your ideas into every day", "アイデアを毎日のスケジュールへ"],
    "账号登录": ["帳號登入", "Sign In", "ログイン"],
    "注册账号": ["註冊帳號", "Sign Up", "新規登録"],
    "用户名": ["使用者名稱", "Username", "ユーザー名"],
    "用户名 *": ["使用者名稱 *", "Username *", "ユーザー名 *"],
    "密码": ["密碼", "Password", "パスワード"],
    "登录 Clotho": ["登入 Clotho", "Sign in to Clotho", "Clotho にログイン"],
    "登录进入工作区": ["登入進入工作區", "Sign in to Workspace", "ワークスペースにログイン"],
    "请输入用户名": ["請輸入使用者名稱", "Enter your username", "ユーザー名を入力"],
    "请输入登录密码": ["請輸入登入密碼", "Enter your password", "パスワードを入力"],
    "显示昵称": ["顯示暱稱", "Display Name", "表示名"],
    "邮箱（可选）": ["信箱（可選）", "Email (optional)", "メール（任意）"],
    "设置密码 *": ["設定密碼 *", "Password *", "パスワード設定 *"],
    "确认密码 *": ["確認密碼 *", "Confirm Password *", "パスワード確認 *"],
    "再次输入密码": ["再次輸入密碼", "Re-enter password", "パスワードを再入力"],
    "显示名称（可选）": ["顯示名稱（可選）", "Display Name (optional)", "表示名（任意）"],
    "忘记密码？": ["忘記密碼？", "Forgot password?", "パスワードをお忘れですか？"],
    "重置登录密码": ["重設登入密碼", "Reset Password", "パスワードをリセット"],
    "← 返回登录": ["← 返回登入", "← Back to Sign In", "← ログインへ戻る"],
    "恢复密钥": ["恢復金鑰", "Recovery Key", "リカバリーキー"],
    "邮箱验证码": ["信箱驗證碼", "Email Code", "メール認証コード"],
    "账号恢复密钥 *": ["帳號恢復金鑰 *", "Account Recovery Key *", "アカウント復元キー *"],
    "设置新密码 *": ["設定新密碼 *", "New Password *", "新しいパスワード *"],
    "确认新密码 *": ["確認新密碼 *", "Confirm New Password *", "新しいパスワード（確認） *"],
    "验证密钥并重置密码": ["驗證金鑰並重設密碼", "Verify Key & Reset Password", "キーを検証してリセット"],
    "绑定邮箱 *": ["綁定信箱 *", "Linked Email *", "登録メールアドレス *"],
    "获取验证码": ["取得驗證碼", "Send Code", "認証コードを送信"],
    "6 位验证码 *": ["6 位驗證碼 *", "6-Digit Code *", "6桁の認証コード *"],
    "验证并重置密码": ["驗證並重設密碼", "Verify & Reset Password", "検証してリセット"],
    "登录密码": ["登入密碼", "Password", "パスワード"],
    "注册并进入工作区": ["註冊並進入工作區", "Create Account & Enter", "登録してワークスペースへ"],
    "正在加载你的工作区…": ["正在載入你的工作區…", "Loading your workspace…", "ワークスペースを読み込み中…"],
    "输入你的用户名": ["輸入你的使用者名稱", "Enter your username", "ユーザー名を入力"],
    "输入密码": ["輸入密碼", "Enter password", "パスワードを入力"],
    "3-32 位字母、数字、下划线或短横线": ["3-32 位字母、數字、底線或短橫線", "3–32 letters, numbers, _ or -", "3〜32文字の英数字・_・-"],
    "例如：Dymone": ["例如：Dymone", "e.g. Dymone", "例：Dymone"],
    "至少 6 位字符": ["至少 6 位字元", "At least 6 characters", "6文字以上"],

    // Navigation & Sidebar
    "工作区": ["工作區", "Workspace", "ワークスペース"],
    "日程安排": ["日程安排", "Schedule", "スケジュール"],
    "计划拟定": ["計畫擬定", "Plan Drafts", "計画草案"],
    "目标制定": ["目標制定", "OKR Goals", "OKR 目標"],
    "执行看板": ["執行看板", "Dashboard", "ダッシュボード"],
    "周期复盘": ["週期復盤", "Reviews", "振り返り"],
    "废弃箱": ["廢棄箱", "Trash", "ゴミ箱"],
    "系统设置": ["系統設定", "Settings", "システム設定"],
    "设置": ["設定", "Settings", "設定"],
    "日程": ["日程", "Today", "予定"],
    "计划": ["計畫", "Plans", "計画"],
    "目标": ["目標", "Goals", "目標"],
    "看板": ["看板", "Board", "ボード"],
    "复盘": ["復盤", "Review", "復盤"],
    "Clotho食用指南": ["Clotho食用指南", "User Guide", "使い方ガイド"],
    "传统": ["傳統", "Classic", "従来"],
    "对话": ["對話", "Agent", "対話"],
    "传统模式": ["傳統模式", "Classic Mode", "従来モード"],
    "对话模式": ["對話模式", "Agent Mode", "対話モード"],
    "AI 队列": ["AI 佇列", "AI Queue", "AI キュー"],
    "配置模型": ["設定模型", "Models", "モデル設定"],
    "未配置 AI 模型": ["未設定 AI 模型", "No AI Model", "AIモデル未設定"],
    "Notion 未连接": ["Notion 未連線", "Notion Off", "Notion 未連携"],
    "三方联动未开启": ["三方聯動未開啟", "Integrations Off", "外部連携オフ"],
    "Notion 已连接": ["Notion 已連線", "Notion Connected", "Notion 連携中"],
    "检测中…": ["偵測中…", "Checking…", "確認中…"],
    "加载中…": ["載入中…", "Loading…", "読み込み中…"],
    "收起导航栏": ["收起導覽列", "Collapse sidebar", "サイドバーを閉じる"],
    "展开导航栏": ["展開導覽列", "Expand sidebar", "サイドバーを開く"],
    "立即拉取最新数据": ["立即拉取最新資料", "Sync latest data now", "最新データを今すぐ同期"],
    "切换浅色/深色主题": ["切換淺色/深色主題", "Toggle light/dark theme", "ライト/ダーク切替"],
    "退出登录": ["登出帳號", "Sign out", "ログアウト"],

    // Common Actions & Status
    "保存": ["儲存", "Save", "保存"],
    "保存中…": ["儲存中…", "Saving…", "保存中…"],
    "取消": ["取消", "Cancel", "キャンセル"],
    "关闭": ["關閉", "Close", "閉じる"],
    "编辑": ["編輯", "Edit", "編集"],
    "删除": ["刪除", "Delete", "削除"],
    "废弃": ["廢棄", "Archive", "廃棄"],
    "确认废弃": ["確認廢棄", "Confirm Archive", "廃棄を確定"],
    "还原": ["還原", "Restore", "復元"],
    "彻底删除": ["徹底刪除", "Delete Forever", "完全削除"],
    "刷新": ["重新整理", "Refresh", "更新"],
    "重试": ["重試", "Retry", "再試行"],
    "复制报错": ["複製報錯", "Copy Error", "エラーをコピー"],
    "已复制 ✓": ["已複製 ✓", "Copied ✓", "コピー済 ✓"],
    "未开始": ["未開始", "To Do", "未着手"],
    "进行中": ["進行中", "In Progress", "進行中"],
    "被打断": ["被打斷", "Interrupted", "中断"],
    "已延期": ["已延期", "Deferred", "延期"],
    "延期完成": ["延期完成", "Done (Late)", "延期完了"],
    "已完成": ["已完成", "Done", "完了"],
    "年度": ["年度", "Yearly", "年間"],
    "月度": ["月度", "Monthly", "月間"],
    "周度": ["週度", "Weekly", "週間"],
    "每日": ["每日", "Daily", "日次"],
    "硬核模式": ["硬核模式", "Hardcore", "ハードコア"],
    "普通模式": ["普通模式", "Balanced", "スタンダード"],
    "休闲模式": ["休閒模式", "Relaxed", "リラックス"],
    "本页目录": ["本頁目錄", "On This Page", "目次"],
    "草案目录": ["草案目錄", "Draft Outline", "草案の目次"],
    "OKR 目录": ["OKR 目錄", "OKR Outline", "OKR 目次"],
    "复盘目录": ["復盤目錄", "Review Outline", "振り返り目次"],

    // Today Schedule View
    "今天": ["今天", "Today", "今日"],
    "明天": ["明天", "Tomorrow", "明日"],
    "昨天": ["昨天", "Yesterday", "昨日"],
    "+ 新建日程": ["+ 新增日程", "+ New Task", "+ 予定を追加"],
    "同步 Notion": ["同步 Notion", "Sync Notion", "Notion 同期"],
    "批量提醒": ["批次提醒", "Batch Remind", "一括リマインド"],
    "拉取今日": ["拉取今日", "Pull Today", "今日を取得"],
    "时间轴视图": ["時間軸檢視", "Timeline", "タイムライン"],
    "清单视图": ["清單檢視", "List View", "リスト表示"],
    "编辑日程": ["編輯日程", "Edit Task", "予定を編集"],
    "日程标题": ["日程標題", "Task Title", "予定タイトル"],
    "当前状态": ["目前狀態", "Status", "ステータス"],
    "优先级": ["優先級", "Priority", "優先度"],
    "日程描述": ["日程描述", "Description", "説明"],
    "进展记录": ["進展記錄", "Progress Note", "進捗メモ"],
    "日程日期": ["日程日期", "Date", "日付"],
    "时段模式": ["時段模式", "Time Mode", "時間モード"],
    "开始时间": ["開始時間", "Start Time", "開始時刻"],
    "结束时间": ["結束時間", "End Time", "終了時刻"],
    "时长(分钟)": ["時長(分鐘)", "Duration (min)", "所要時間(分)"],
    "快捷时长：": ["快捷時長：", "Quick duration:", "クイック時間："],
    "关联目标": ["關聯目標", "Linked Goal", "関連目標"],
    "保存后同步到第三方应用": ["儲存後同步至第三方應用", "Sync to third-party apps after saving", "保存後に外部アプリへ同期"],
    "已配置": ["已設定", "Ready", "設定済"],
    "未配置": ["未設定", "Not set", "未設定"],
    "苹果日历": ["Apple 行事曆", "Apple Calendar", "Apple カレンダー"],
    "今日日程助手": ["今日日程助手", "Schedule Assistant", "スケジュールアシスタント"],
    "这次计划主要打算做什么呢？": ["這次計畫主要打算做什麼呢？", "What do you want to focus on?", "今回の計画で何を優先しますか？"],
    "按照你想优先推进的目标顺序点选标签吧！": ["按照你想優先推進的目標順序點選標籤吧！", "Click goal tags in the order you'd like to prioritize!", "優先したい順に目標タグを選択してください！"],
    "补充特别诉求": ["補充特別訴求", "Extra preferences", "追加の希望・条件"],

    // Plan Drafts View
    "新建计划草案": ["新增計畫草案", "New Plan Draft", "新規計画草案"],
    "+ 新建计划对话": ["+ 新增計畫對話", "+ New Plan Chat", "+ 新規計画チャット"],
    "计划周期": ["計畫週期", "Plan Period", "計画期間"],
    "历史版本": ["歷史版本", "Version", "バージョン"],
    "版本说明": ["版本說明", "Version Notes", "変更メモ"],
    "三档推进方案对比": ["三檔推進方案對比", "3-Tier Pacing Comparison", "3段階ペース比較"],
    "计划文档": ["計畫文件", "Plan Document", "計画ドキュメント"],
    "结构化任务清单": ["結構化任務清單", "Structured Tasks", "構造化タスクリスト"],
    "切换成结构化任务清单": ["切換成結構化任務清單", "Switch to Structured Tasks", "タスクリストへ切替"],
    "切换成计划文档": ["切換成計畫文件", "Switch to Plan Document", "計画ドキュメントへ切替"],
    "拟写入目标": ["擬寫入目標", "Proposed Goals", "作成予定の目標"],
    "拟写入任务": ["擬寫入任務", "Proposed Tasks", "作成予定のタスク"],
    "审阅评论与迭代调整": ["審閱評論與迭代調整", "Review Notes & Revisions", "レビューと改訂"],
    "仅保存建议": ["僅儲存建議", "Save Note Only", "メモのみ保存"],
    "采纳并落盘": ["採納並落盤", "Approve & Apply", "採用して反映"],
    "已采纳入库": ["已採納入庫", "Approved", "採用済み"],
    "✓ 已采纳入库": ["✓ 已採納入庫", "✓ Approved", "✓ 採用済み"],
    "待审阅采纳": ["待審閱採納", "Pending Review", "レビュー待ち"],
    "对话生成": ["對話生成", "Agent Chat", "対話生成"],
    "所有草案": ["所有草案", "All Drafts", "すべての草案"],
    "废弃草案": ["廢棄草案", "Archive Draft", "草案を廃棄"],

    // Goals View
    "+ 新建 OKR": ["+ 新增 OKR", "+ New OKR", "+ 新規 OKR"],
    "+ 手动新建": ["+ 手動新增", "+ Manual", "+ 手動作成"],
    "+ 新建目标对话": ["+ 新增目標對話", "+ New Goal Chat", "+ 新規目標チャット"],
    "AI 生成年度目标": ["AI 生成年度目標", "AI Annual Goals", "AI 年間目標生成"],
    "复盘回写进度": ["復盤回寫進度", "Review Writeback", "振り返り進捗反映"],
    "目标标签": ["目標標籤", "Goal Tags", "目標タグ"],
    "按月全景": ["按月全景", "Overview", "全体表示"],
    "待审阅草稿与后台提炼": ["待審閱草稿與後台提煉", "Drafts & AI Extraction", "下書き・AI抽出中"],
    "关键结果二次调整": ["關鍵結果二次調整", "Adjust Key Results", "KR の微調整"],
    "均分权重": ["均分權重", "Equal Weights", "均等配分"],
    "归一至 100%": ["歸一至 100%", "Normalize 100%", "100% に正規化"],
    "+ 手动加 KR": ["+ 手動加 KR", "+ Add KR", "+ KR を追加"],

    // Dashboard & Reviews
    "图表模式": ["圖表模式", "Chart View", "チャート"],
    "纯文本": ["純文字", "Plain Text", "テキスト"],
    "核心执行数据": ["核心執行資料", "Core Execution Metrics", "コア実行指標"],
    "动态重排记录": ["動態重排記錄", "Dynamic Reschedule Log", "動的リスケ履歴"],
    "OKR 评估总览": ["OKR 評估總覽", "OKR Assessment Overview", "OKR 評価サマリー"],
    "KR 评估记录": ["KR 評估記錄", "KR Assessments", "KR 評価記録"],
    "自动回写变化": ["自動回寫變化", "Auto Writeback Changes", "自動進捗更新"],
    "废弃复盘": ["廢棄復盤", "Archive Review", "振り返りを廃棄"],
    "历史复盘": ["歷史復盤", "Past Reviews", "過去の振り返り"],
    "发起复盘": ["發起復盤", "Generate Review", "振り返り作成"],
    "30 秒速览": ["30 秒速覽", "30s Brief", "30秒サマリー"],
    "P0 高优达成": ["P0 高優達成", "P0 Completion", "P0 達成率"],
    "专注投入时长": ["專注投入時長", "Focus Time", "集中時間"],
    "动态重排 / 插队": ["動態重排 / 插隊", "Reschedules / Urgent", "リスケ / 割込"],
    "本周无已完成任务记录。": ["本週無已完成任務記錄。", "No completed tasks recorded this period.", "この期間の完了タスク記録はありません。"],
    "本周期暂无动态重排与顺延记录": ["本週期暫無動態重排與順延記錄", "No reschedules or deferrals this period", "この期間のリスケ・延期記録はありません"],

    // Settings
    "用户信息": ["使用者資訊", "User & Profile", "ユーザー情報"],
    "安全与数据": ["安全與資料", "Security & Data", "セキュリティ・データ"],
    "系统偏好、个人信息与数据安全统一管理，可通过右侧目录快速直达目标模块": [
      "系統偏好、個人資訊與資料安全統一管理，可透過右側目錄快速直達目標模組",
      "Manage system preferences, personal profile, and data security. Jump to any section from the right-hand directory.",
      "システム設定・ユーザー情報・データセキュリティを一元管理。右側の目次から各項目へ移動できます。",
    ],
    "AI 模型管理": ["AI 模型管理", "AI Model Management", "AI モデル管理"],
    "主题与外观": ["主題與外觀", "Theme & Appearance", "テーマと外観"],
    "生态联动": ["生態聯動", "Integrations", "外部連携"],
    "定时规划与复盘": ["定時規劃與復盤", "Scheduled Planning & Reviews", "定期計画と振り返り"],
    "双端推送提醒": ["雙端推播提醒", "Push Notifications", "プッシュ通知"],
    "个人信息与账号": ["個人資訊與帳號", "Profile & Account", "プロフィールとアカウント"],
    "作息、时区与同步": ["作息、時區與同步", "Schedule, Timezone & Sync", "稼働時間・タイムゾーン・同期"],
    "安全与加密": ["安全與加密", "Security & Encryption", "セキュリティと暗号化"],
    "备份与导出": ["備份與匯出", "Backup & Export", "バックアップとエクスポート"],
    "运行日志": ["執行日誌", "Runtime Logs", "実行ログ"],
    "已配置 AI 模型": ["已設定 AI 模型", "Configured AI Models", "設定済み AI モデル"],
    "+ 添加模型": ["+ 新增模型", "+ Add Model", "+ モデル追加"],
    "分场景模型路由": ["分場景模型路由", "Model Routing by Scenario", "用途別モデルルーティング"],
    "默认主力模型": ["預設主力模型", "Default Primary Model", "デフォルト主力モデル"],
    "规划草案 & 复盘模型": ["計畫草案 & 復盤模型", "Planning & Review Model", "計画・振り返りモデル"],
    "突发动态重排模型": ["突發動態重排模型", "Dynamic Reschedule Model", "動的リスケモデル"],
    "跟随默认主力模型": ["跟隨預設主力模型", "Follow Default Model", "デフォルト主力に従う"],
    "保存路由配置": ["儲存路由設定", "Save Routing", "ルーティングを保存"],
    "可为「年/月/周规划与复盘」指定强推理模型，为「突发动态重排」指定低延迟快速模型。": [
      "可為「年/月/週規劃與復盤」指定強推理模型，為「突發動態重排」指定低延遲快速模型。",
      "Assign a stronger reasoning model for planning & reviews, and a low-latency model for dynamic rescheduling.",
      "計画・振り返り用に高精度モデル、動的リスケ用に低遅延モデルを個別に割り当てられます。",
    ],
    "主力模型限流或不可用时，允许自动回退到其他备用模型（默认关闭，严格只使用当前指定模型）": [
      "主力模型限流或不可用時，允許自動回退到其他備用模型（預設關閉，嚴格只使用目前指定模型）",
      "Allow automatic fallback to backup models when the primary model is rate-limited (off by default).",
      "主力モデルが制限・障害時に予備モデルへ自動切替を許可（既定オフ：指定モデルのみ使用）",
    ],
    "交互模式切换": ["互動模式切換", "Interaction Mode", "操作モード切替"],
    "传统工作台模式": ["傳統工作台模式", "Classic Workspace", "クラシックワークスペース"],
    "经典表单与面板视图 · 适合手动微调每一条 OKR、草案和日程": [
      "經典表單與面板檢視 · 適合手動微調每一條 OKR、草案和日程",
      "Structured forms & panels for fine-grained control over every OKR, draft, and task.",
      "フォームとパネルで OKR・草案・予定を細かく調整できます。",
    ],
    "对话引导模式": ["對話引導模式", "Guided Agent Mode", "対話ガイドモード"],
    "像跟搭档聊天一样轻松规划 · 选择题定目标、悬浮球调日程、30 秒看复盘": [
      "像跟搭檔聊天一樣輕鬆規劃 · 選擇題定目標、懸浮球調日程、30 秒看復盤",
      "Plan naturally via chat — multiple-choice goal refinement, floating schedule assistant, and 30s review briefs.",
      "チャット感覚で計画作成：選択肢で目標整理・フローティング助手・30秒振り返り。",
    ],
    "界面语言": ["介面語言", "Interface Language", "表示言語"],
    "动态背景主题": ["動態背景主題", "Dynamic Background", "動的背景テーマ"],
    "星星主题": ["星星主題", "Starfield", "星空テーマ"],
    "✦ 星星主题": ["✦ 星星主題", "✦ Starfield", "✦ 星空テーマ"],
    "浅金星辰随今日完成率点亮 · 满载带拖尾滑落": [
      "淺金星辰隨今日完成率點亮 · 滿載帶拖尾滑落",
      "Golden stars light up with today's completion rate and glide with trails when full.",
      "今日の達成率に応じて星が輝き、積もると尾を引いて流れ落ちます。",
    ],
    "下雪主题": ["下雪主題", "Snowfall", "雪テーマ"],
    "冬日晶莹飘雪与轻霜檐雪 · 满载慢悠悠飘落": [
      "冬日晶瑩飄雪與輕霜簷雪 · 滿載慢悠悠飄落",
      "Gentle winter snowfall accumulating softly atop cards before drifting down.",
      "カードの上に柔らかく積もり、ゆっくり舞い落ちる冬の雪エフェクト。",
    ],
    "关闭背景": ["關閉背景", "Off", "オフ"],
    "关闭动态背景": ["關閉動態背景", "No Dynamic Background", "動的背景オフ"],
    "纯色极简画布 · 零粒子绘制，专注省电": [
      "純色極簡畫布 · 零粒子繪製，專注省電",
      "Clean solid canvas with zero particle rendering for maximum focus and battery life.",
      "パーティクル描画なしのシンプル背景で集中と省電力を両立。",
    ],
    "已关闭": ["已關閉", "Off", "オフ"],
    "粒子动态效果": ["粒子動態效果", "Particle Motion", "パーティクル動き"],
    "动态飘落": ["動態飄落", "Animated", "アニメーション"],
    "静态省电": ["靜態省電", "Static (Eco)", "静的（省電力）"],
    "主题模式": ["主題模式", "Color Theme", "カラーテーマ"],
    "浅色模式": ["淺色模式", "Light Mode", "ライトモード"],
    "深色模式": ["深色模式", "Dark Mode", "ダークモード"],
    "纯净白底": ["純淨白底", "Clean light surface", "明るいライト画面"],
    "深邃黑底": ["深邃黑底", "Deep dark surface", "落ち着いたダーク画面"],
    "随系统自动切换": ["隨系統自動切換", "Match OS appearance", "OS の設定に連動"],
    "配色外观": ["配色外觀", "Color Theme", "カラーテーマ"],
    "浅色": ["淺色", "Light", "ライト"],
    "深色": ["深色", "Dark", "ダーク"],
    "跟随系统": ["跟隨系統", "System", "システム"],
    "Liquid Glass 磨砂玻璃": ["Liquid Glass 磨砂玻璃", "Liquid Glass Material", "Liquid Glass すりガラス"],
    "Liquid Glass 液态玻璃": ["Liquid Glass 液態玻璃", "Liquid Glass Material", "Liquid Glass すりガラス"],
    "开启": ["開啟", "On", "オン"],
    "关闭": ["關閉", "Off", "オフ"],
    "恢复默认": ["恢復預設", "Reset Defaults", "初期値に戻す"],
    "保存主题与外观设置": ["儲存主題與外觀設定", "Save Appearance", "外観設定を保存"],
    "苹果日历联动": ["Apple 行事曆聯動", "Apple Calendar Integration", "Apple カレンダー連携"],
    "自定义密文加密": ["自訂密文加密", "Custom Passphrase Encryption", "カスタム暗号化"],
    "数据导出下载": ["資料匯出下載", "Data Export", "データエクスポート"],
    "系统运行日志": ["系統執行日誌", "System Runtime Logs", "システム実行ログ"],
    "本机系统级推送": ["本機系統級推播", "Native Web Push", "ネイティブ Web Push 通知"],
    "废弃保留策略": ["廢棄保留策略", "Trash Retention Policy", "ゴミ箱保持ポリシー"],
    "清空废弃箱": ["清空廢棄箱", "Empty Trash", "ゴミ箱を空にする"],
    "每日开工时间": ["每日開工時間", "Workday Start", "始業時刻"],
    "每日收工时间": ["每日收工時間", "Workday End", "終業時刻"],
    "午休时段": ["午休時段", "Lunch Break", "昼休み"],
    "晚休时段": ["晚休時段", "Evening Break", "夕方の休憩"],
    "时区": ["時區", "Timezone", "タイムゾーン"],
    "保存作息与同步设置": ["儲存作息與同步設定", "Save Schedule & Sync", "稼働時間と同期を保存"],
  };

  // Parametric patterns for dynamic counts/labels when lang is en or ja
  const REGEX_TRANSLATIONS = [
    {
      re: /^目标标签 \((\d+)\/(\d+)\)$/,
      en: (_, a, b) => `Goal Tags (${a}/${b})`,
      ja: (_, a, b) => `目標タグ (${a}/${b})`,
    },
    {
      re: /^对话记录 \((\d+)\)$/,
      en: (_, n) => `Chat History (${n})`,
      ja: (_, n) => `対話履歴 (${n})`,
    },
    {
      re: /^按月全景 \((\d+)\)$/,
      en: (_, n) => `Overview (${n})`,
      ja: (_, n) => `全体表示 (${n})`,
    },
    {
      re: /^月度 \((\d+)\)$/,
      en: (_, n) => `Monthly (${n})`,
      ja: (_, n) => `月間 (${n})`,
    },
    {
      re: /^周度 \((\d+)\)$/,
      en: (_, n) => `Weekly (${n})`,
      ja: (_, n) => `週間 (${n})`,
    },
    {
      re: /^年度 \((\d+)\)$/,
      en: (_, n) => `Yearly (${n})`,
      ja: (_, n) => `年間 (${n})`,
    },
    {
      re: /^结构化任务清单 \((\d+) 项\)$/,
      en: (_, n) => `Structured Tasks (${n})`,
      ja: (_, n) => `構造化タスクリスト (${n}件)`,
    },
    {
      re: /^拟写入目标 \((\d+)\)$/,
      en: (_, n) => `Proposed Goals (${n})`,
      ja: (_, n) => `作成予定の目標 (${n})`,
    },
    {
      re: /^拟写入任务 \((\d+)\)$/,
      en: (_, n) => `Proposed Tasks (${n})`,
      ja: (_, n) => `作成予定のタスク (${n})`,
    },
    {
      re: /^模型：(.+)$/,
      en: (_, m) => `Model: ${m}`,
      ja: (_, m) => `モデル: ${m}`,
    },
    {
      re: /^v(\d+) 版本说明$/,
      en: (_, v) => `v${v} Release Notes`,
      ja: (_, v) => `v${v} 変更メモ`,
    },
    {
      re: /^共 (\d+) 条要点$/,
      en: (_, n) => `${n} highlights`,
      ja: (_, n) => `計 ${n} 件`,
    },
    {
      re: /^共 (\d+) 项日程$/,
      en: (_, n) => `${n} tasks`,
      ja: (_, n) => `全 ${n} 件の予定`,
    },
    {
      re: /^共 (\d+) 项目标$/,
      en: (_, n) => `${n} objectives`,
      ja: (_, n) => `全 ${n} 件の目標`,
    },
    {
      re: /^(\d+) 个关键结果$/,
      en: (_, n) => `${n} Key Results`,
      ja: (_, n) => `${n} 件の重要結果 (KR)`,
    },
    {
      re: /^当前保留 (\d+) 天$/,
      en: (_, n) => `Retained for ${n} days`,
      ja: (_, n) => `保持期間 ${n} 日`,
    },
    {
      re: /^采纳(.+)并落盘$/,
      en: (_, m) => `Approve & Apply (${m})`,
      ja: (_, m) => `${m}を採用して反映`,
    },
    {
      re: /^提交建议并让 AI 修订为 v(\d+)$/,
      en: (_, v) => `Submit & Revise to v${v}`,
      ja: (_, v) => `提案を送信して v${v} へ改訂`,
    },
  ];

  // Lightweight Simplified -> Traditional Chinese term & character conversion for fallback UI strings
  const S2T_TERMS = [
    ["系统设置", "系統設定"],
    ["个人信息", "個人資訊"],
    ["数据", "資料"],
    ["账号", "帳號"],
    ["登录", "登入"],
    ["注册", "註冊"],
    ["退出", "登出"],
    ["配置", "設定"],
    ["默认", "預設"],
    ["切换", "切換"],
    ["计划", "計畫"],
    ["目标", "目標"],
    ["复盘", "復盤"],
    ["废弃", "廢棄"],
    ["还原", "還原"],
    ["删除", "刪除"],
    ["保存", "儲存"],
    ["刷新", "重新整理"],
    ["加载", "載入"],
    ["检测", "偵測"],
    ["连接", "連線"],
    ["联动", "聯動"],
    ["推送", "推播"],
    ["导出", "匯出"],
    ["导入", "匯入"],
    ["备份", "備份"],
    ["日志", "日誌"],
    ["密钥", "金鑰"],
    ["密码", "密碼"],
    ["时区", "時區"],
    ["时段", "時段"],
    ["时间", "時間"],
    ["定时", "定時"],
    ["队列", "佇列"],
    ["导航", "導覽"],
    ["弹窗", "彈窗"],
    ["按钮", "按鈕"],
    ["标签", "標籤"],
    ["图标", "圖示"],
    ["图表", "圖表"],
    ["纯文本", "純文字"],
    ["目录", "目錄"],
    ["点击", "點擊"],
    ["点选", "點選"],
    ["支持", "支援"],
    ["启用", "啟用"],
    ["开启", "開啟"],
    ["关闭", "關閉"],
    ["选择", "選擇"],
    ["当前", "目前"],
    ["历史", "歷史"],
    ["记录", "記錄"],
    ["审阅", "審閱"],
    ["采纳", "採納"],
    ["评论", "評論"],
    ["修订", "修訂"],
    ["评估", "評估"],
    ["进展", "進展"],
    ["进度", "進度"],
    ["专注", "專注"],
    ["顺延", "順延"],
    ["打断", "打斷"],
    ["锁定", "鎖定"],
    ["优先", "優先"],
    ["权重", "權重"],
    ["归类", "歸類"],
    ["关联", "關聯"],
    ["提炼", "提煉"],
    ["创建", "建立"],
    ["编辑", "編輯"],
    ["确定", "確定"],
    ["确认", "確認"],
    ["显示", "顯示"],
    ["隐藏", "隱藏"],
    ["展开", "展開"],
    ["主题", "主題"],
    ["外观", "外觀"],
    ["浅色", "淺色"],
    ["跟随", "跟隨"],
    ["动效", "動效"],
    ["背景", "背景"],
    ["生态", "生態"],
    ["苹果日历", "Apple 行事曆"],
    ["界面", "介面"],
    ["语言", "語言"],
    ["简体", "簡體"],
    ["繁体", "繁體"],
  ];

  const S2T_CHAR_SRC = "万与专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏云亚产亩亲亿仅从仑仓仪们价众优伙会伞伟传伤伦伪伯伴伸似但位低住体何余佛作你佣佩佳使例供依侠侦侧侨侪侬侮侯侵便促俄俊俏俐俗俘保俞信俩修俯俱仓个倍倒倔倘候倚借倡倦倩倪伦债值倾假伟偏做停健偶偷偿傀傅傍杰伞备催傲傻像僚僧僵价僻仪亿俭儒尽层届属屡岁岂岗岛岩岭岳岸峡峰崇崎崩崭嵌巍川州巡帅师帐帜带帧席帮常帽幅幕币干并广庄庆床序库应底店庙府庞废度座庭庶康庸廉廊廓延建开异弃张弥弦弯弱弹强归当录彦彻彼征径待很律徐徒得徘徙御复微德心忆忌忍志忘忙忠忧快忱念忽怀态怒怕怜思怠急怎怨总恳恶恼悄悉悠患悦悬悯悲情惊惑惜惠惧惨惩惫惭惯惰想惹愁愈愉意愚感愿慈慌慎慕慢慧慨慰慷憋憎怜凭宪害宴家容宽宾宿寂寄密富寒察寡寝实宁审写宽宠宝将专尊寻对导小少尔尘尚尝尤就尺尼尽尾局层居屈屋展属屠屡履屯山岁岂岖岗岚岛岩岭岳";
  const S2T_CHAR_DST = "萬與專業叢東絲丟兩嚴喪個豐臨為麗舉麼義烏樂喬習鄉書買亂爭於虧雲亞產畝親億僅從侖倉儀們價眾優伙會傘偉傳傷倫偽伯伴伸似但位低住體何餘佛作你傭佩佳使例供依俠偵側僑儕儂侮侯侵便促俄俊俏俐俗俘保俞信倆修俯俱倉個倍倒倔倘候倚借倡倦倩倪倫債值傾假偉偏做停健偶偷償傀傅傍傑傘備催傲傻像僚僧僵價僻儀億儉儒盡層屆屬屢歲豈崗島岩嶺岳岸峽峰崇崎崩嶄嵌巍川州巡帥師帳幟帶幀席幫常帽幅幕幣干並廣莊慶床序庫應底店廟府龐廢度座庭庶康庸廉廊廓延建開異棄張彌弦彎弱彈強歸當錄彥徹彼徵徑待很律徐徒得徘徙御復微德心憶忌忍志忘忙忠憂快忱念忽懷態怒怕憐思怠急怎怨總懇惡惱悄悉悠患悅懸憫悲情驚惑惜惠懼慘懲憊慚慣惰想惹愁愈愉意愚感願慈慌慎慕慢慧慨慰慷憋憎憐憑憲害宴家容寬賓宿寂寄密富寒察寡寢實寧審寫寬寵寶將專尊尋對導小少爾塵尚嘗尤就尺尼盡尾局層居屈屋展屬屠屢履屯山歲豈嶇崗嵐島岩嶺岳";
  const S2T_CHAR_MAP = (() => {
    const m = new Map();
    const n = Math.min(S2T_CHAR_SRC.length, S2T_CHAR_DST.length);
    for (let i = 0; i < n; i++) {
      if (S2T_CHAR_SRC[i] !== S2T_CHAR_DST[i]) m.set(S2T_CHAR_SRC[i], S2T_CHAR_DST[i]);
    }
    return m;
  })();

  function toTraditionalChinese(str) {
    let out = String(str || "");
    for (const [s, t] of S2T_TERMS) {
      if (out.includes(s)) out = out.split(s).join(t);
    }
    let res = "";
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      res += S2T_CHAR_MAP.get(ch) || ch;
    }
    return res;
  }

  function translateText(raw, lang = currentLang) {
    if (!raw || lang === "zh-CN") return raw;
    const str = String(raw);
    const trimmed = str.trim();
    if (!trimmed) return str;

    const langIdx = lang === "zh-TW" ? 0 : lang === "en" ? 1 : 2;
    const exact = PHRASE_MAP[trimmed];
    if (exact && exact[langIdx]) {
      const lead = str.slice(0, str.indexOf(trimmed));
      const trail = str.slice(str.indexOf(trimmed) + trimmed.length);
      return `${lead}${exact[langIdx]}${trail}`;
    }

    if (lang === "en" || lang === "ja") {
      for (const rule of REGEX_TRANSLATIONS) {
        const m = rule.re.exec(trimmed);
        if (m && typeof rule[lang] === "function") {
          const lead = str.slice(0, str.indexOf(trimmed));
          const trail = str.slice(str.indexOf(trimmed) + trimmed.length);
          return `${lead}${rule[lang](...m)}${trail}`;
        }
      }
      return str;
    }

    if (lang === "zh-TW") {
      return toTraditionalChinese(str);
    }
    return str;
  }

  function t(key, fallback = "", vars = null) {
    const entry = DICT[key];
    let text = (entry && (entry[currentLang] || entry["zh-CN"])) || fallback || key;
    if (!entry && fallback && currentLang !== "zh-CN") {
      text = translateText(fallback, currentLang);
    }
    if (vars && typeof vars === "object") {
      Object.entries(vars).forEach(([k, v]) => {
        text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v ?? ""));
      });
    }
    return text;
  }

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "CODE" || tag === "PRE" || tag === "TEXTAREA") return true;
    if (el.hasAttribute("data-no-i18n")) return true;
    if (el.classList && (el.classList.contains("md-body") || el.classList.contains("rte-editor"))) return true;
    return false;
  }

  function translateElementAttributes(el, lang = currentLang) {
    if (!el || el.nodeType !== 1) return;
    if (el.hasAttribute("data-i18n")) {
      const key = el.getAttribute("data-i18n");
      const val = t(key, el.getAttribute("data-i18n-default") || el.textContent);
      if (val && el.textContent !== val) el.textContent = val;
    }
    const attrs = ["placeholder", "title", "aria-label"];
    let cached = origAttrMap.get(el);
    if (!cached) {
      cached = {};
      origAttrMap.set(el, cached);
    }
    attrs.forEach((attr) => {
      const i18nKey = el.getAttribute(`data-i18n-${attr}`);
      if (i18nKey) {
        const val = t(i18nKey, el.getAttribute(attr) || "");
        if (val && el.getAttribute(attr) !== val) el.setAttribute(attr, val);
        return;
      }
      if (!el.hasAttribute(attr)) return;
      const curVal = el.getAttribute(attr) || "";
      if (!(attr in cached)) {
        cached[attr] = curVal;
      }
      const nextVal = lang === "zh-CN" ? cached[attr] : translateText(cached[attr], lang);
      if (nextVal !== curVal) el.setAttribute(attr, nextVal);
    });
  }

  function translateSubtree(root = document.body, lang = currentLang) {
    if (!root) return;
    if (root.nodeType === 1) {
      if (shouldSkipElement(root)) return;
      translateElementAttributes(root, lang);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 1) {
          return shouldSkipElement(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        }
        if (node.nodeType === 3) {
          const parent = node.parentElement;
          if (!parent || shouldSkipElement(parent)) return NodeFilter.FILTER_REJECT;
          if (parent.hasAttribute("data-i18n")) return NodeFilter.FILTER_REJECT;
          return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      },
    });
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === 1) {
        translateElementAttributes(node, lang);
      } else if (node.nodeType === 3) {
        let orig = origTextMap.get(node);
        if (orig === undefined) {
          orig = node.nodeValue;
          origTextMap.set(node, orig);
        }
        const nextVal = lang === "zh-CN" ? orig : translateText(orig, lang);
        if (nextVal !== node.nodeValue) {
          node.nodeValue = nextVal;
        }
      }
      node = walker.nextNode();
    }
  }

  function applyStaticTranslations() {
    const meta = LANG_META[currentLang] || LANG_META["zh-CN"];
    document.documentElement.lang = meta.htmlLang;
    document.documentElement.setAttribute("data-lang", meta.code);
    document.title = t("app.title", document.title);
    if (document.body) {
      translateSubtree(document.body, currentLang);
    }
  }

  function flushPendingNodes() {
    rafQueued = false;
    if (currentLang === "zh-CN") {
      pendingNodes.clear();
      return;
    }
    const nodes = Array.from(pendingNodes);
    pendingNodes.clear();
    nodes.forEach((n) => {
      if (document.body && document.body.contains(n)) {
        translateSubtree(n, currentLang);
      }
    });
  }

  function startObserver() {
    if (observer || !document.body || typeof MutationObserver === "undefined") return;
    observer = new MutationObserver((mutations) => {
      if (currentLang === "zh-CN") return;
      for (const m of mutations) {
        if (m.type === "childList" && m.addedNodes.length) {
          m.addedNodes.forEach((n) => {
            if (n.nodeType === 1 && !shouldSkipElement(n)) {
              pendingNodes.add(n);
            } else if (n.nodeType === 3 && n.parentElement && !shouldSkipElement(n.parentElement)) {
              pendingNodes.add(n.parentElement);
            }
          });
        }
      }
      if (pendingNodes.size && !rafQueued) {
        rafQueued = true;
        requestAnimationFrame(flushPendingNodes);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function getLang() {
    return currentLang;
  }

  function setLang(nextLang, opts = {}) {
    const normalized = SUPPORTED_LANGS.includes(nextLang) ? nextLang : "zh-CN";
    const changed = normalized !== currentLang;
    currentLang = normalized;
    try {
      localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // ignore
    }
    applyStaticTranslations();
    if (changed || opts.forceNotify) {
      listeners.forEach((fn) => {
        try {
          fn(normalized);
        } catch {
          // ignore
        }
      });
    }
    return normalized;
  }

  function onChange(fn) {
    if (typeof fn === "function") listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getSupportedLangs() {
    return SUPPORTED_LANGS.map((code) => ({ ...LANG_META[code] }));
  }

  // Boot automatically once DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      applyStaticTranslations();
      startObserver();
    });
  } else {
    applyStaticTranslations();
    startObserver();
  }

  return {
    SUPPORTED_LANGS,
    LANG_META,
    getSupportedLangs,
    getLang,
    setLang,
    t,
    translateText,
    translateSubtree,
    applyStaticTranslations,
    onChange,
  };
})();
