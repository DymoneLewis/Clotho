/* Clotho — Long-Form Editorial Blog Documentation & First-Run Welcome (v116) */
window.ClothoGuide = function initClothoGuide(ctx) {
  const { escapeHtml } = window.ClothoAPI;
  const { openModal, closeModal } = window.ClothoUI;
  const { state, switchView } = ctx;

  function renderRichText(text) {
    return escapeHtml(String(text || ""))
      .replace(/\*\*([^*]+)\*\*/g, '<strong class="guide-ui-term">$1</strong>')
      .replace(/`([^`]+)`/g, '<code class="guide-inline-code">$1</code>');
  }

  function getGuideUserKey() {
    const p = state.userProfile;
    const raw = (p && (p.id || p.username)) || "default";
    return String(raw).trim().toLowerCase();
  }

  function maybeShowFirstLoginGuide() {
    if (!state.userProfile) return;
    const seenKey = `clotho_guide_seen_${getGuideUserKey()}`;
    if (localStorage.getItem(seenKey) === "1") return;
    try {
      localStorage.setItem(seenKey, "1");
    } catch {}
    setTimeout(() => {
      const overlay = document.getElementById("modal-overlay");
      if (overlay && overlay.classList.contains("hidden")) {
        openClothoGuideModal({ isFirstLogin: true });
      }
    }, 360);
  }

  function renderTableHtml(table) {
    if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows)) return "";
    return `
      ${table.intro ? `<p class="guide-table-intro">${renderRichText(table.intro)}</p>` : ""}
      <div class="guide-table-wrap">
        <table class="guide-prose-table">
          <thead>
            <tr>${table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>
          </thead>
          <tbody>
            ${table.rows
              .map(
                (row) => `<tr>${row.map((cell) => `<td>${renderRichText(cell)}</td>`).join("")}</tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderBlockHtml(block) {
    if (!block) return "";
    if (block.type === "p") {
      return `<p class="guide-p">${renderRichText(block.text)}</p>`;
    }
    if (block.type === "h3") {
      return `<h3 class="guide-h3" id="${escapeHtml(block.id || "")}">${escapeHtml(block.text)}</h3>`;
    }
    if (block.type === "callout") {
      return `
        <aside class="guide-callout">
          ${block.title ? `<div class="guide-callout-title">${escapeHtml(block.title)}</div>` : ""}
          <p class="guide-callout-text">${renderRichText(block.text)}</p>
        </aside>
      `;
    }
    if (block.type === "quote") {
      return `<blockquote class="guide-quote">${renderRichText(block.text)}</blockquote>`;
    }
    if (block.type === "table") {
      return renderTableHtml(block);
    }
    if (block.type === "ul" || block.type === "ol") {
      const tag = block.type;
      const cls = tag === "ol" ? "guide-ol" : "guide-ul";
      const itemsHtml = (block.items || [])
        .map((item) => {
          if (typeof item === "string") {
            return `<li>${renderRichText(item)}</li>`;
          }
          return `<li><strong class="guide-item-lead">${escapeHtml(item.term)}</strong>：${renderRichText(item.desc)}</li>`;
        })
        .join("");
      return `
        ${block.lead ? `<p class="guide-list-lead">${renderRichText(block.lead)}</p>` : ""}
        <${tag} class="${cls}">${itemsHtml}</${tag}>
      `;
    }
    return "";
  }

  function buildGuideChapters() {
    return [
      {
        id: "guide-start",
        tocLabel: "快速上手",
        chapterTag: "入门篇",
        title: "快速上手：认识两种交互模式并接通 AI 模型",
        ctaLabel: "去配置 AI 模型",
        ctaAction: () => {
          state.settingsTab = "models";
          switchView("settings");
        },
        blocks: [
          {
            type: "p",
            text: "Clotho 的核心思路很朴素：先定清楚长期想做成什么，再把大目标一步步拆进年、月、周和每天的日程里，遇到临时打断就随时重排，周末用真实完成数据做复盘。你不需要先学一套复杂的方法论，只要按自己当下的状态挑一种顺手的模式就能开始。",
          },
          {
            type: "h3",
            id: "guide-start-modes",
            text: "两种交互模式怎么选",
          },
          {
            type: "p",
            text: "系统默认进入 **传统** 模式。无论你停在哪个页面，都可以点顶栏左上角的 **传统 / 对话** 开关自由切换，两种模式读写的是同一份日程、计划、目标与复盘数据，切换不会丢失任何记录。",
          },
          {
            type: "table",
            intro: "以下对比帮助你决定当下用哪种模式更顺手：",
            headers: ["交互模式", "页面形态", "最适合的场景"],
            rows: [
              [
                "**对话模式**",
                "日程页采用无外框的沉浸式时钟与聊天界面，计划、目标与复盘页居中对话、右侧贴边书签查阅文档",
                "脑子里只有模糊想法、不知道怎么拆步骤，或刚起床、临时被打断想快速让 Clotho 帮你想方案",
              ],
              [
                "**传统模式**",
                "直接展开完整的表单、列表、时间轴、看板与双栏文档视图",
                "今天要做什么已经很清楚，习惯自己直接新建、拖拽编辑、对照文档做精细调整",
              ],
            ],
          },
          {
            type: "h3",
            id: "guide-start-models",
            text: "4 步接通你的 AI 模型",
          },
          {
            type: "p",
            text: "在使用 AI 拆解目标、生成三档计划草案、动态重排和周期复盘前，需要先接入至少一个大模型。Clotho 支持 OpenAI、Google Gemini、DeepSeek、Anthropic Claude、OpenRouter，以及自定义 OpenAI 兼容接口和本地 Ollama，配置弹窗里已经附带了各家获取 API 密钥的指引和直达链接。",
          },
          {
            type: "ol",
            lead: "按以下顺序完成首次模型配置：",
            items: [
              "点左下角的 **系统设置** 图标，在 **系统设置** 分区下找到 **AI 模型管理**，点右上角 **+ 添加模型**。",
              "选择你常用的模型厂商，按弹窗内指引填入 API 密钥并选好模型名称，点保存后列表中会出现对应的模型卡片。",
              "点模型卡片上的 **测试连通**。看到连通成功提示，就说明模型已经可以正常工作。",
              "如果担心单家服务偶发限流或拥堵，再添加一个备用模型，在下方 **分场景模型路由** 中勾选允许自动回退并点 **保存路由配置**。即便所有上游 AI 暂时都连不上，日程重排也会自动降级到本地规则引擎，照样帮你排出不撞时间的安排。",
            ],
          },
        ],
      },
      {
        id: "guide-today",
        tocLabel: "一、日程安排",
        chapterTag: "模块一",
        title: "日程安排：从早起规划到晚间收尾",
        ctaLabel: "打开日程安排",
        ctaAction: () => switchView("today"),
        blocks: [
          {
            type: "p",
            text: "日程安排是你每天打开次数最多的工作台。很多人的计划之所以坚持不下去，并不是不够努力，而是计划太死板——早上晚起半小时、下午临时插一个会，整张清单就全乱了。Clotho 把每日执行和临时重排合在同一个模块里，让你顺着一天的真实变化随时微调。",
          },
          {
            type: "h3",
            id: "guide-today-momentum",
            text: "对话模式下的沉浸式布局与悬浮日程面板",
          },
          {
            type: "p",
            text: "切到 **对话** 模式进入 **日程安排** 后，页面去掉了厚重的卡片边框，直接透出当前的星空、落雪或静态主题背景。页面正中是大号实时时钟与随时间变化的招呼语，下方提出今天的焦点问题，紧接着是常用快捷指令与你的输入框，打开就能直接开始聊。",
          },
          {
            type: "ul",
            lead: "配合界面左右两个轻巧入口，你可以边聊边核对日程：",
            items: [
              {
                term: "顶栏历史记录按钮",
                desc: "紧靠在顶栏 **传统 / 对话** 切换开关右侧。点开后向下浮出历史会话抽屉，可以随时切回之前聊过的日程对话或点 **+ 新对话** 回到清爽的时钟首页，展开时不会晃动中间的时钟。",
              },
              {
                term: "右侧悬浮日程面板",
                desc: "点屏幕右侧贴边的日程书签，书签会平滑展开为一个悬浮面板，标题实时显示 **今日日程** 的已完成数与总日程数。面板默认以 **时间轴** 视图呈现，顶部按钮可一键切到 **列表** 视图，点右上角关闭图标或按 `Esc` 即可收起。你在面板里可以直接修改任务状态、填写进展、锁定或延期，状态变更后标题里的完成数会立刻同步更新。",
              },
            ],
          },
          {
            type: "h3",
            id: "guide-today-modes",
            text: "三种排布方式与多列时间轴",
          },
          {
            type: "p",
            text: "并不是每一件事都需要精确到几点几分。Clotho 支持在同一天里混用三种排布方式，并且时间轴遇到同一时段重叠的多件事时会自动分列并排显示，不会互相遮挡，同时用一条实时移动的时间线标出当下所处的位置。",
          },
          {
            type: "ul",
            lead: "你可以按任务性质选择最合适的排布方式：",
            items: [
              {
                term: "精确时间块与锁定",
                desc: "适合会议、课程或需要整段专注的工作。点击锁形图标可以锁定时间块，后续 AI 动态重排时不会挪动已经锁定的安排。",
              },
              {
                term: "松散时段与快速结算",
                desc: "适合家务、阅读、零碎回复这类不想被精确时刻绑住的事。只需指定上午、下午或晚间，并列几条子待办；时段结束后点 **快速结算**，勾一勾做完的条目就能低成本更新进展。",
              },
              {
                term: "周期性固定日程",
                desc: "新建或编辑任务时选择每天、工作日、每周末或每周重复，系统会自动按周期为你生成对应日程，免去反复手动录入。",
              },
            ],
          },
          {
            type: "h3",
            id: "guide-today-reschedule",
            text: "自然语言建任务、双栏重排与专注时钟",
          },
          {
            type: "p",
            text: "不想逐项填表单时，在新建任务弹窗顶部直接输入一句自然语言，例如明天下午两点半开两小时评审会，AI 会自动帮你拆出标题、开始时间、时长和优先级。如果当天出现突发状况需要重排，系统会把传统日程区一分为二，左边保留原安排，右边展示新方案，你可以直接采纳整套新方案，也可以在左右两栏里按条挑着混搭。",
          },
          {
            type: "p",
            text: "双栏重排顶部有一条可折叠的 **系统自检与记忆生效** 提示条，透明列出这次排程套用了哪些个人习惯、自动修正了哪些时间冲突。如果你连续两次以上因为类似原因废弃重排建议，例如多次写明晚上不想排高强度运动，系统会弹出一条轻量确认卡，问你是否把它转正为长期习惯。",
          },
          {
            type: "p",
            text: "无论处在对话模式还是传统模式，点页面右下角的 **专注时钟** 悬浮球，或者点顶部票据卡的 **专注时钟** 按钮，就能让整个页面收束进入全屏专注时钟，支持正计时、倒计时与番茄钟。星空主题下会有随专注时长不断增多的星辰环绕旋转，落雪主题下会有雪花不断飘落附着在时间数字上，静态主题则保持纯粹的液态玻璃时间变化。中途点 **收起** 会退回当前页面并在右下角以悬浮球持续显示倒计时，随时再点即可展开；计时结束随手记一句感想，系统自动更新任务进展；点 **做完了** 会触发票据撕开收尾动效。每次重排都会留存一份日程版本快照，觉得不如旧版时可以随时退回。",
          },
          {
            type: "ol",
            lead: "按一天的节奏，推荐这样串联使用日程安排：",
            items: [
              "早上醒来打开 **日程安排**，在对话里发一句「我刚醒，今天想先推进画画，下午 3 点临时加了个会」，或在传统模式点选标签云图提交变化，对比方案后确认采纳。",
              "开工时点右下角悬浮球开启 **专注时钟** 专心推进；半路被紧急事务打断时，直接告诉 Clotho，系统会截断当前任务并把剩余部分拆分续排到后面。",
              "随时点右侧书签展开悬浮日程面板勾选完成状态，观察达成数稳步往上走。",
              "晚上收尾时，对松散时段任务点 **快速结算**，没做完的事项点延期图标温和顺延到明天。",
            ],
          },
        ],
      },
      {
        id: "guide-drafts",
        tocLabel: "二、计划拟定",
        chapterTag: "模块二",
        title: "计划拟定：把年、月、周、日串成一条线",
        ctaLabel: "打开计划拟定",
        ctaAction: () => switchView("drafts"),
        blocks: [
          {
            type: "p",
            text: "很多人写周计划时容易拍脑袋：要么把日程塞得像机器一样满，执行两天就崩；要么忘了这个月真正该推进的核心目标。Clotho 的 **计划拟定** 模块覆盖年、月、周、日四个维度，在你起草低维度计划前，系统会自动读取你已经采纳的上级计划、活跃目标的进度缺口、本周期已过天数的真实完成情况、近 7 天动态重排记录、历史废弃原因以及长期个人习惯，从源头避免重复安排和过度透支。",
          },
          {
            type: "h3",
            id: "guide-drafts-features",
            text: "标签云图、三档节奏对比与视图切换",
          },
          {
            type: "ul",
            lead: "拟定一份靠谱的计划时，你可以充分利用下面几项设计：",
            items: [
              {
                term: "目标标签云图与富文本诉求",
                desc: "传统模式顶部会根据对应周期的目标达成率生成方形关键词云图。进度越落后的标签，方块越大，一眼提醒你哪条主线最需要补课；按你打算优先推进的顺序点选标签块，再在下方富文本输入框用加粗、高亮或列表补充特别要求即可。",
              },
              {
                term: "硬核、普通、休闲三档方案对比",
                desc: "每次生成计划草案都会同步给出三档节奏方案。点开任意一档卡片，可以清晰看到方案节奏说明、预计达成目标所需时长、按期达成的风险提示，以及用不同色段标出当前进度与预计增量的目标进度条，方便你按精力实情做取舍。",
              },
              {
                term: "计划文档与结构化任务清单互切",
                desc: "草案正文右上角提供视图切换图标，点 **切换成结构化任务清单** 或 **切换成计划文档** 即可无缝切换。任务清单会自动按周期粒度分组，日计划分上午下午晚间，周计划分周一到周日，月计划按周分组，年计划按月分组。",
              },
              {
                term: "现实负载体检与顺手领微挑战",
                desc: "在 **对话** 模式下起草计划时，Clotho 会先亮出你近 7 天的真实投入与完成率作为 **现实负载体检**，帮你把预期拉回地面；方案采纳落盘后，还会从 **成长档案** 同步推荐 3 个轻量微挑战，顺手领一个热身就能自动加入今日日程。",
              },
            ],
          },
          {
            type: "h3",
            id: "guide-drafts-howto",
            text: "周日晚制定下周计划的完整流程",
          },
          {
            type: "ol",
            lead: "每周日晚花几分钟把下周节奏定下来：",
            items: [
              "打开 **计划拟定**，先将计划周期选为周计划。",
              "在 **对话** 模式里直接说说下周想重点推进的事以及哪几天会比较忙，回答 Clotho 提出的几道开放选择题；习惯填表的话，在 **传统** 模式依次点选标签云图并写下特别要求后提交。",
              "生成任务会在后台运行，切去别的页面也不会中断。等右上角 **AI 队列** 提示完成后回来查看草案，依次切过硬核、普通、休闲三档卡片对比预期推进和风险说明。",
              "选中最符合你下周精力状态的一档点采纳，日程就会正式写入对应日期。如果整版都不合心意，点废弃并写下原因，系统会记入参考记录，下次生成自动避开类似排法。",
            ],
          },
        ],
      },
      {
        id: "guide-goals",
        tocLabel: "三、目标制定",
        chapterTag: "模块三",
        title: "目标制定：把模糊愿望拆成看得见的进度",
        ctaLabel: "打开目标制定",
        ctaAction: () => switchView("goals"),
        blocks: [
          {
            type: "p",
            text: "「今年想变健康」「想把画画学好」这类念头之所以容易不了了之，是因为它们缺少明确的衡量标准。Clotho 用目标与关键结果的方法帮你管理年、月、周三层方向，界面上简称 OKR 与 KR：目标用来定方向，关键结果用来写清楚怎么才算做到，并给每条关键结果分配权重。",
          },
          {
            type: "h3",
            id: "guide-goals-core",
            text: "对话共创、层级拆解与年度标签体系",
          },
          {
            type: "ul",
            lead: "不用自己对着空白表单硬凑标准格式，这个模块提供三条捷径：",
            items: [
              {
                term: "用大白话聊出量化目标",
                desc: "在 **对话** 模式点 **+ 新建目标对话**，或在 **传统** 模式点 **AI 生成年度目标**，像平时聊天一样说出想法。AI 会把需要你拍板的地方整理成选择题，也支持自由补充，聊两三轮就能整理出带验收标准和权重的年度目标。",
              },
              {
                term: "年度拆月度与周度一键归类",
                desc: "年度目标确定后，可以直接从卡片拆解出对应的月度目标和关键结果。如果你某周先随手记了周目标、后面才补上月度目标，在未归类的周目标卡片上点 **关联月度 OKR**，选好对应月目标再点 **一键关联**，进度就会层层向上汇总。",
              },
              {
                term: "年度 12 标签串联全系统",
                desc: "每个年度最多维护 12 个精炼的目标标签，制定年目标时由 AI 自动提炼，制定月和周目标时自动复用现有标签。点页面顶部 **目标标签** 可以随时改名、整理或为历史老目标一键补全标签。这套标签同时驱动计划拟定的关键词云图与成长档案的一万小时技能树。",
              },
            ],
          },
          {
            type: "ol",
            lead: "第一次搭建自己的目标体系时，按从大到小的顺序最清晰：",
            items: [
              "先定 2 到 4 个年度核心目标，把模糊愿望落到可衡量的关键结果上，同时顺带建好你的年度目标标签。",
              "采纳年度目标后，立刻拆出这个月最值得先推的月度目标，避免年度愿望悬在半空。",
              "每逢周初补充或关联本周目标，让每天日程清单里的每一项行动都能往上找到归属。",
            ],
          },
        ],
      },
      {
        id: "guide-dashboard",
        tocLabel: "四、执行看板",
        chapterTag: "模块四",
        title: "执行看板：看懂自己的真实节奏与负荷",
        ctaLabel: "打开执行看板",
        ctaAction: () => switchView("dashboard"),
        blocks: [
          {
            type: "p",
            text: "执行看板不是用来给你制造打卡压力的成绩单，而是一面帮你诚实观察自己时间去向的镜子。页面上所有数字都直接来自你真实的任务打卡、专注计时和动态重排记录，支持按日、周、月、年四个时间尺度回看任意历史周期。",
          },
          {
            type: "ul",
            lead: "看板上最值得关注的四组信息如下：",
            items: [
              {
                term: "核心执行指标",
                desc: "一眼呈现总完成率、最高优先级任务也就是界面上标为 P0 的达成率、顺延率，以及累计专注投入时长。总完成率偶尔不高没关系，只要 P0 达成率稳住，核心主线就在向前推。",
              },
              {
                term: "每日执行趋势图",
                desc: "在同一张图里并排展示每天完成的任务数量与完成率走势，帮你看出自己一周里哪几天精力最旺、哪几天最容易掉速。",
              },
              {
                term: "当前周期活跃目标进度",
                desc: "把本周期正在推进的目标集中列在下方，不用来回切页面就能核对目标距离终点还差多少。",
              },
              {
                term: "动态重排归因明细",
                desc: "完整记录本周期每一次调整、顺延、紧急插队、拆分与取消的原因。连续几周看下来，最常打断你的真实瓶颈会自己浮出水面。",
              },
            ],
          },
          {
            type: "callout",
            title: "实用建议：不用每天盯数据",
            text: "每晚睡前花十秒看一眼今日完成率与 P0 达成率，心里有数即可；真正值得细看的是周末复盘前，切到周或月视图找出最容易顺延的时段，在下一周期排计划时主动留出缓冲。",
          },
        ],
      },
      {
        id: "guide-reviews",
        tocLabel: "五、周期复盘",
        chapterTag: "模块五",
        title: "周期复盘：用客观数据沉淀经验并回写目标",
        ctaLabel: "打开周期复盘",
        ctaAction: () => switchView("reviews"),
        blocks: [
          {
            type: "p",
            text: "自己写周报或复盘最容易流于形式——凭模糊记忆写几句「下周要更努力」，既没看到真实进展，也改不掉老毛病。Clotho 的 **周期复盘** 会把本周期实际完成的任务、专注时长记录、未完成与顺延明细全部汇总给 AI，生成有据可查的周、月、年复盘报告，并自动把真实成果回写到对应的关键结果进度中。",
          },
          {
            type: "h3",
            id: "guide-reviews-views",
            text: "图表模式、纯文本模式与 30 秒速览",
          },
          {
            type: "ul",
            lead: "复盘报告默认以易读的组件形式呈现，同时保留完整文本与快捷衔接：",
            items: [
              {
                term: "图表与纯文本双模式",
                desc: "默认开启图表模式，用可视化图表呈现核心数据，并用可展开的折叠卡片展示每条目标的评估结果与自动回写变化；点开卡片能看完整标题、进度条增长区间和回写依据。如果你习惯一口气通读全文或复制归档，顶部按钮可随时切回纯文本模式。",
              },
              {
                term: "对话模式专属 30 秒速览",
                desc: "在 **对话** 模式下查看复盘时，顶部会额外提炼出一张 **30 秒速览** 卡片，只保留做得最好的 1 件事、最拖节奏的 1 个原因和下周期只需微调的 1 个小动作。点卡片上的 **带着这条去聊下周计划**，系统会直接把复盘结论带进下周期的计划对话里。",
              },
              {
                term: "定时自动复盘",
                desc: "如果你不想每周手动触发，可以前往 **系统设置** 下的 **定时规划与复盘**，设好固定时间由系统后台自动生成并回写进度。",
              },
            ],
          },
          {
            type: "ol",
            lead: "每周末或月末按以下 3 步收尾最省心：",
            items: [
              "进入 **周期复盘**，选好要总结的周、月或年周期并触发生成，右上角 **AI 队列** 会在后台完成计算。",
              "报告生成后，在图表模式下扫一眼核心数据，并点开目标评估卡片确认自动回写的进度是否贴合你的真实体感。",
              "如果正在使用 **对话** 模式，直接点顶部 **带着这条去聊下周计划**，顺手开启下一周期规划，把复盘结论落进新一周的日程。",
            ],
          },
        ],
      },
      {
        id: "guide-growth",
        tocLabel: "六、成长档案",
        chapterTag: "模块六",
        title: "成长档案：基于一万小时定律的长期积累",
        ctaLabel: "打开成长档案",
        ctaAction: () => switchView("growth"),
        blocks: [
          {
            type: "p",
            text: "成长档案记录你在每个长期方向上实打实投入的时间与突破。Clotho 不做连续打卡焦虑和断签惩罚，哪怕中间忙了一周停下来，之前攒下的每一小时专注和每一次目标推进依然算数，且全部成长与成就记录仅保存在你自己的本地工作区中。",
          },
          {
            type: "h3",
            id: "guide-growth-tree",
            text: "一万小时 6 阶技能树与现实阶段校准",
          },
          {
            type: "p",
            text: "系统会自动按照你的年度目标标签生成对应的技能分支。每完成与该标签关联的日程和专注计时，累计小时数与节点进度就会实时增长。点页面上的 **AI 校准全部现实阶段**，AI 会结合你当前的累计投入与完成内容，告诉你自己大概处于该真实行业的什么阶段，以及迈向下一阶段还差多少积累。",
          },
          {
            type: "table",
            intro: "每条目标标签分支遵循以下 6 个一万小时定律阶段里程碑：",
            headers: ["成长阶梯", "累计专注门槛", "阶段意义"],
            rows: [
              ["第 1 阶", "2 小时", "破冰起步，完成从零到一的真实尝试"],
              ["第 2 阶", "15 小时", "跨过新鲜期，建立初步手感与固定节奏"],
              ["第 3 阶", "200 小时", "形成稳定方法与可复现的基础产出"],
              ["第 4 阶", "1000 小时", "具备扎实的专业熟练度，能独立应对复杂任务"],
              ["第 5 阶", "3500 小时", "进入深度精进期，形成鲜明的个人风格与判断力"],
              ["第 6 阶", "10000 小时", "一万小时殿堂，长期主义沉淀出的领域标杆"],
            ],
          },
          {
            type: "h3",
            id: "guide-growth-ach",
            text: "个人成就图鉴、传奇契约与周期微挑战",
          },
          {
            type: "ul",
            lead: "除了技能树，页面里还有三种陪伴式正向反馈：",
            items: [
              {
                term: "纯本地个人成就图鉴",
                desc: "按由易到难的顺序排列，记录你在单领域专注时长、晨间专注、周期复盘等维度跨越的里程碑，全部属于你的个人本地空间。",
              },
              {
                term: "个人传奇契约",
                desc: "点 **+ 立下传奇契约** 可以为自己定下一件今年最想兑现的大事，例如完成一千张速写或跑完半程马拉松。最多同时进行 3 个契约，兑现后会自动铸造一枚专属纪念徽章。",
              },
              {
                term: "计划配套微挑战",
                desc: "每次生成计划后，系统会配套 3 个贴合当下目标的小挑战。你可以按需领取、换一个或跳过；领取后会自动加进今日日程，完成后自动结算经验值。",
              },
            ],
          },
        ],
      },
      {
        id: "guide-trash",
        tocLabel: "七、废弃箱",
        chapterTag: "模块七",
        title: "废弃箱：14 天无损恢复与避坑沉淀",
        ctaLabel: "打开废弃箱",
        ctaAction: () => switchView("trash"),
        blocks: [
          {
            type: "p",
            text: "在 Clotho 中，绝大多数删除操作都不是直接销毁，而是先转入废弃态。这样你在大刀阔斧整理旧目标、清理冗余任务或推倒重做计划草案时，永远有后悔药可吃。",
          },
          {
            type: "ul",
            lead: "废弃箱为你提供三层保护与复用能力：",
            items: [
              {
                term: "覆盖 5 类核心数据",
                desc: "日程任务、目标 OKR、计划草案、复盘报告与目标标签删除后统一进入废弃箱，支持按类型筛选并点开预览完整内容。",
              },
              {
                term: "自定义安全保留期",
                desc: "默认安全保留 14 天，你可以在废弃箱页面顶部随时改为 1 至 90 天。保留期内可随时一键无损还原回原位；到期后系统自动清理，也可以手动彻底清空。",
              },
              {
                term: "AI 废弃原因沉淀",
                desc: "废弃 AI 生成的计划草案或动态重排方案时，弹窗会请你简短写下废弃原因。这些原因会自动记录下来，后续 AI 再帮你排计划和重排时会主动参考，少踩重复的坑。",
              },
            ],
          },
        ],
      },
      {
        id: "guide-settings",
        tocLabel: "八、系统设置",
        chapterTag: "模块八",
        title: "系统设置：三栏配置全景指南",
        ctaLabel: "打开系统设置",
        ctaAction: () => {
          state.settingsTab = "system";
          switchView("settings");
        },
        blocks: [
          {
            type: "p",
            text: "所有工作区配置按 **系统设置**、**用户信息**、**安全与数据** 三个大类整理，每个分区右侧都配有悬浮目录，点一下就能跳到对应配置块，不用上下翻找。",
          },
          {
            type: "h3",
            id: "guide-settings-system",
            text: "第一栏：系统设置",
          },
          {
            type: "ul",
            lead: "管理 AI 引擎、外观样式、外部工具联动与定时自动化：",
            items: [
              {
                term: "AI 模型管理",
                desc: "添加多家大模型、测试连通、切换默认主力模型，以及为规划复盘和突发重排分别指定路由与自动回退。",
              },
              {
                term: "主题与外观",
                desc: "切换浅色、深色或跟随系统，选择星空、落雪或关闭动态背景，独立开关液态玻璃效果并调节透明度，切换简体中文、繁体中文、英语与日语。平时想快速换主题，也可以直接点左下角主题图标，展开 3 行 2 列的卡片一键切换星空、落雪、静态各自的深浅色模式。",
              },
              {
                term: "生态联动",
                desc: "按需打通 Notion、Obsidian 与苹果日历，每张联动卡片里都内置了折叠式接入教程。配置好后，左侧栏底部会实时显示当前已经联动的三方系统，编辑日程时也可以自由勾选本次要同步到哪些应用。",
              },
              {
                term: "定时规划与复盘",
                desc: "设置每周自动生成计划草案与自动生成复盘报告的固定时间，省去手动触发。",
              },
              {
                term: "双端推送提醒",
                desc: "开启浏览器本机推送或填写 Bark 推送地址，并点击发送测试提醒验证手机与电脑是否能正常收到通知。",
              },
            ],
          },
          {
            type: "h3",
            id: "guide-settings-user",
            text: "第二栏：用户信息",
          },
          {
            type: "ul",
            lead: "管理个人资料、日常作息边界与长期排程记忆：",
            items: [
              {
                term: "个人信息与账号",
                desc: "修改头像、显示昵称与登录密码，自定义 Clotho 的沟通风格和规划原则，也可以随时一键恢复系统推荐人设。",
              },
              {
                term: "作息、时区与同步",
                desc: "通过下拉菜单选择所在时区，配置每天开工与收工时间、午休与晚休时段，以及自动拉取最新数据的频率。",
              },
              {
                term: "个人规划记忆",
                desc: "集中查看、编辑、新增或停用 Clotho 记住的路程缓冲、精力时段、最小连续时间块与作息禁忌。你在对话中提过一次的长期规律，例如每次去健身来回各有 15 分钟路程，会自动记住并由排程内核严格执行；也支持从历史数据一键归纳总结。",
              },
            ],
          },
          {
            type: "h3",
            id: "guide-settings-security",
            text: "第三栏：安全与数据",
          },
          {
            type: "ul",
            lead: "把隐私与数据主权握在自己手里：",
            items: [
              {
                term: "数据存储与云同步",
                desc: "默认采用纯本地存储，数据保存在本机浏览器与本地数据库中；需要电脑和手机多端互通时，可以手动开启云端增量同步。",
              },
              {
                term: "安全与加密",
                desc: "设置个人自定义密钥，独立开关网络传输加密与数据库落盘加密。",
              },
              {
                term: "备份与导出",
                desc: "配置定时自动备份，或一键导出可直接导入 Notion 与 Obsidian 的标准化压缩包，随时带走全量数据。",
              },
              {
                term: "后台活跃定时任务与运行日志",
                desc: "查看当前运行中的后台定时任务状态；管理员账号还可以额外查看系统运行日志用于排查问题。",
              },
            ],
          },
        ],
      },
      {
        id: "guide-tips",
        tocLabel: "九、效率技巧",
        chapterTag: "进阶篇",
        title: "日常顺手效率技巧",
        ctaLabel: "回到日程安排",
        ctaAction: () => switchView("today"),
        blocks: [
          {
            type: "p",
            text: "下面五个小入口藏在各个页面的边角，顺手用起来能省下不少重复操作：",
          },
          {
            type: "ul",
            items: [
              {
                term: "右上角 AI 队列",
                desc: "计划草案生成、目标提炼、日程重排和周期复盘全部在后台异步运行，提交后可以放心切去别的页面做事。随时点右上角 **AI 队列** 查看任务进度、采纳结果或一键重试失败任务。",
              },
              {
                term: "自定义对话快捷按钮",
                desc: "在对话模式欢迎页点 **自定义** 或 **自定义快捷按钮**，可以按日、周、月、年维度保存自己最常发给 Clotho 的指令，下次点一下直接发送。",
              },
              {
                term: "左下角 3 行 2 列主题速切卡",
                desc: "点左下角主题按钮会平滑展开一张 3 行 2 列的主题卡片，直接点选星空、落雪、静态各自的深色或浅色模式，不用专门跑去系统设置里翻找。",
              },
              {
                term: "善用 Esc 键随时收起与返回",
                desc: "打开右侧悬浮日程面板、主题卡片、弹窗，或在对话模式翻到右侧详情页看文档时，按键盘 `Esc` 键即可快速收起或滑回会话；AI 生成回复中途按 `Esc` 也能立即停止并把刚发的话回填进输入框修改。",
              },
              {
                term: "收起左侧栏获得宽阔画布",
                desc: "点左侧导航顶部的收起图标，侧栏会折成左上角悬浮图标，左下角四个快捷按钮会竖排收在下方，把更多空间留给阅读和专注。",
              },
            ],
          },
        ],
      },
    ];
  }

  function mountGuideToc(chapters) {
    const tocMount = document.getElementById("guide-toc-mount");
    if (!tocMount || !window.ClothoComponents || typeof window.ClothoComponents.mountTocRail !== "function") {
      return;
    }
    const items = [];
    (chapters || []).forEach((ch) => {
      items.push({ id: ch.id, label: ch.tocLabel || ch.title, level: 1 });
      (ch.blocks || []).forEach((b) => {
        if (b.type === "h3" && b.id) {
          items.push({ id: b.id, label: b.text, level: 2 });
        }
      });
    });
    window.ClothoComponents.mountTocRail(tocMount, {
      key: "guide-toc",
      title: "指南目录",
      offsetTop: 88,
      isActiveView: () => state.view === "guide",
      items,
    });
  }

  function renderGuideView() {
    const chapters = buildGuideChapters();
    const container = document.getElementById("view-container");
    if (!container) return;

    const chaptersHtml = chapters
      .map(
        (ch, idx) => `
        <section class="guide-chapter" id="${escapeHtml(ch.id)}" aria-labelledby="${escapeHtml(ch.id)}-title">
          ${idx > 0 ? `<hr class="guide-chapter-divider" />` : ""}
          <div class="guide-chapter-head">
            <div class="guide-chapter-title-block">
              <span class="guide-chapter-kicker">${escapeHtml(ch.chapterTag)}</span>
              <h2 class="guide-h2" id="${escapeHtml(ch.id)}-title">${escapeHtml(ch.title)}</h2>
            </div>
            <button type="button" class="btn btn-sm guide-chapter-cta" data-guide-cta="${escapeHtml(ch.id)}">${escapeHtml(ch.ctaLabel)} →</button>
          </div>
          <div class="guide-chapter-body">
            ${(ch.blocks || []).map(renderBlockHtml).join("")}
          </div>
        </section>`
      )
      .join("");

    container.innerHTML = `
      <div class="doc-with-toc guide-blog-layout">
        <article class="glass-panel doc-main-col guide-blog-article">
          <header class="guide-article-header">
            <div class="guide-article-kicker">CLOTHO 使用手册</div>
            <h1 class="guide-article-title">Clotho 使用指南</h1>
            <p class="guide-article-lead">把想法，织进每一天的日程。这篇指南面向日常使用 Clotho 规划目标与安排日程的你：初次打开建议先按入门篇完成 AI 模型接入，日常遇到具体场景时可直接通过右侧目录跳到对应章节查阅。</p>
            <div class="guide-article-meta">
              <span>覆盖 8 大核心模块</span>
              <span aria-hidden="true">·</span>
              <span>包含完整步骤与日常示例</span>
              <span aria-hidden="true">·</span>
              <span>传统与对话模式通用</span>
            </div>
            <div class="guide-article-actions">
              <button type="button" class="btn btn-primary btn-sm" data-qs-action="models">先去接入 AI 模型 →</button>
              <button type="button" class="btn btn-sm" data-qs-action="goals">定下今年核心目标</button>
              <button type="button" class="btn btn-sm" data-qs-action="today">回到今日日程</button>
            </div>
          </header>

          <div class="guide-article-content">
            ${chaptersHtml}
          </div>
        </article>
        <div id="guide-toc-mount" class="cc-toc-mount"></div>
      </div>
    `;

    const byId = Object.fromEntries(chapters.map((c) => [c.id, c]));
    container.querySelectorAll("[data-guide-cta]").forEach((btn) => {
      btn.onclick = () => {
        const target = byId[btn.dataset.guideCta];
        if (target && typeof target.ctaAction === "function") target.ctaAction();
      };
    });

    container.querySelectorAll("[data-qs-action]").forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset.qsAction;
        if (act === "models") {
          state.settingsTab = "models";
          switchView("settings");
        } else if (act === "goals") {
          switchView("goals");
        } else {
          switchView("today");
        }
      };
    });

    mountGuideToc(chapters);
  }

  function openClothoGuideModal({ isFirstLogin = false } = {}) {
    openModal(`
      <div class="card-header">
        <h2 class="card-title">欢迎来到 Clotho ${isFirstLogin ? `<span class="badge badge-approved" style="margin-left:6px">首次使用</span>` : ""}</h2>
      </div>
      <p class="page-sub" style="margin:0 0 14px">把想法，织进每一天的日程。按下面 3 步完成初始配置，就能开始安排今天：</p>
      <div class="guide-welcome-list">
        <div class="guide-sec-box">
          <div class="guide-sec-heading">1. 接通一个 AI 模型</div>
          <p class="guide-card-desc">${renderRichText("打开 **系统设置** 的 **AI 模型管理**，点 **+ 添加模型** 填入厂商密钥并点 **测试连通**，看到连通成功提示即可开始。")}</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">2. 写下大目标并定好计划</div>
          <p class="guide-card-desc">${renderRichText("在 **目标制定** 用大白话说出想做的事，拆成可衡量的关键结果；再去 **计划拟定** 对比硬核、普通、休闲三档方案，挑一套采纳。")}</p>
        </div>
        <div class="guide-sec-box">
          <div class="guide-sec-heading">3. 排好今天并随时微调</div>
          <p class="guide-card-desc">${renderRichText("进入 **日程安排** 开始第一项任务，临时有变随时让 Clotho 重排；周末打开 **周期复盘**，系统按真实完成情况自动更新目标进度。")}</p>
        </div>
      </div>
      <div class="guide-footer-bar">
        <button type="button" class="btn btn-sm" id="btn-welcome-full-guide">阅读完整使用指南</button>
        <div class="form-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-welcome-go-models">去配置 AI 模型 →</button>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-guide-close">先逛逛</button>
        </div>
      </div>
    `, { closeOnBackdrop: true, wide: true });

    const fullBtn = document.getElementById("btn-welcome-full-guide");
    if (fullBtn) {
      fullBtn.onclick = () => {
        closeModal();
        switchView("guide");
      };
    }
    const goModels = document.getElementById("btn-welcome-go-models");
    if (goModels) {
      goModels.onclick = () => {
        closeModal();
        state.settingsTab = "models";
        switchView("settings");
      };
    }
    const gClose = document.getElementById("btn-guide-close");
    if (gClose) gClose.onclick = closeModal;
  }

  return {
    maybeShowFirstLoginGuide,
    openClothoGuideModal,
    renderGuideView,
  };
};
