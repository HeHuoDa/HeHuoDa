/**
 * Issue #174 的 27 院候选核验线索。只读展示，不构成来源登记、栏目配置或网络白名单。
 * checkedAt 与 observations 是研究时观察；所有候选仍需重新完成管理端人工核验。
 */
export interface CollegeVerificationCandidate {
  collegeId: string;
  collegeName: string;
  sourceId: string;
  officialUrl: string;
  candidateChannels: readonly {
    channelId: string;
    channelUrl: string;
    status: "pending_full_validation";
    enabled: false;
  }[];
  sampleNoticeUrls: readonly string[];
  checkedAt: string;
  status: "pending";
  reason: string;
  observations: {
    homePageOutcome: "text_read" | "timeout_or_internal_error";
    candidateListsOutcome: "text_read" | "timeout_or_cache_miss";
    sampleArticlesOutcome:
      "text_read" | "timeout_or_cache_miss_or_inaccessible";
    pagination: "not_verified";
    dates: "not_verified";
    attachmentsAndHosts: "not_verified";
    robotsDnsTls: "not_tested";
  };
  note?: string;
}

export const collegeVerificationCandidates: readonly CollegeVerificationCandidate[] =
  [
    {
      collegeId: "agriculture",
      collegeName: "农学院",
      sourceId: "college-agriculture",
      officialUrl: "https://nxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "agriculture-channel-1",
          channelUrl: "https://nxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "agriculture-channel-2",
          channelUrl: "https://nxy.sicau.edu.cn/sqyr1/cxcy.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://nxy.sicau.edu.cn/info/1133/15025.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验创新创业栏目前两页：当届中国国际大学生创新大赛校内选拔赛、挑战杯校赛通知与普通通知并存；已登记来源 agriculture（默认停用）",
    },
    {
      collegeId: "animal-science",
      collegeName: "动物科技学院",
      sourceId: "college-animal-science",
      officialUrl: "https://dky.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "animal-science-channel-1",
          channelUrl: "https://dky.sicau.edu.cn/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "animal-science-channel-2",
          channelUrl: "https://dky.sicau.edu.cn/xsgz/xgdt.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://dky.sicau.edu.cn/info/1032/16853.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-02 核验通知公告：6条，分页无可点击链接；已登记来源 animal-science（默认停用）。另核学生工作 xsgz/xgdt.htm 前3页，确有分页，但抽样未取得当届报名正例，保持未注册；通知公告单页与这次抽样均不证明全院首年历史完整覆盖。",
    },
    {
      collegeId: "veterinary-medicine",
      collegeName: "动物医学院",
      sourceId: "college-veterinary-medicine",
      officialUrl: "https://dyy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "veterinary-medicine-channel-1",
          channelUrl: "https://dyy.sicau.edu.cn/xwzx1/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "veterinary-medicine-channel-2",
          channelUrl: "https://dyy.sicau.edu.cn/xsgz1/xsgl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://dyy.sicau.edu.cn/info/1013/136203.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验通知公告：生泰尔杯、天康杯专业技能竞赛通知；历史页可遍历；已登记来源 veterinary-medicine（默认停用）",
    },
    {
      collegeId: "grassland-science",
      collegeName: "草业科技学院",
      sourceId: "college-grassland-science",
      officialUrl: "https://cgst.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "grassland-science-channel-1",
          channelUrl: "https://cgst.sicau.edu.cn/index/tzgg/xsl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "grassland-science-channel-2",
          channelUrl: "https://cgst.sicau.edu.cn/xsgz/cxcy.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://cgst.sicau.edu.cn/info/1059/15538.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验学生类栏目：第 2 页有 2026 年草学类专业综合实践技能大赛报名通知；列表只有月/日无年份，日期以正文为准；转载教务处条目按站外跳过；已登记来源 grassland-science（默认停用）",
    },
    {
      collegeId: "fisheries",
      collegeName: "水产学院",
      sourceId: "college-fisheries",
      officialUrl: "https://scxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "fisheries-channel-1",
          channelUrl: "https://scxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "fisheries-channel-2",
          channelUrl: "https://scxy.sicau.edu.cn/xsgz/xgdt.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://scxy.sicau.edu.cn/info/1021/4501.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验通知公告：2026 年大学生职业规划大赛院赛通知；已登记来源 fisheries（默认停用）",
    },
    {
      collegeId: "forestry",
      collegeName: "林学院",
      sourceId: "college-forestry",
      officialUrl: "https://lxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "forestry-channel-1",
          channelUrl: "https://lxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "forestry-channel-2",
          channelUrl: "https://lxy.sicau.edu.cn/xsgz/xgdt.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://lxy.sicau.edu.cn/info/1041/9786.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验通知公告：第十四届职业规划大赛院内选拔赛预通知；列表日期拆为「日」与「年-月」两块；已登记来源 forestry（默认停用）",
    },
    {
      collegeId: "horticulture",
      collegeName: "园艺学院",
      sourceId: "college-horticulture",
      officialUrl: "https://yyx.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "horticulture-channel-1",
          channelUrl: "https://yyx.sicau.edu.cn/xsgz/xsgzxw.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "horticulture-channel-2",
          channelUrl: "https://yyx.sicau.edu.cn/xyxw/xytz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://yyx.sicau.edu.cn/info/1058/9372.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验学院通知栏目前两页：当届职业规划大赛校内选拔赛、茶学技能大赛通知与团员名单公示并存；列表日期拆成「年-月」与「日」两块；已登记来源 horticulture（默认停用）",
    },
    {
      collegeId: "landscape-architecture",
      collegeName: "风景园林学院",
      sourceId: "college-landscape-architecture",
      officialUrl: "https://fjylxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "landscape-architecture-channel-1",
          channelUrl: "https://fjylxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://fjylxy.sicau.edu.cn/info/1046/55091.htm"],
      checkedAt: "2026-12-06",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-12-06 核验原 /xwzx1/tzgg.htm 与旧候选 /jxyj/xskcjs.htm 均已 404，网站首页已改版指向 /index/tzgg.htm（列表仅含月/日无年份，正文含完整日期与附件列表）；已更新默认停用来源 landscape-architecture（adapter version 2），正式启用仍须走管理端人工核验",
    },
    {
      collegeId: "resources",
      collegeName: "资源学院",
      sourceId: "college-resources",
      officialUrl: "https://zyxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "resources-channel-1",
          channelUrl: "https://zyxy.sicau.edu.cn/sy/xsgz1.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://zyxy.sicau.edu.cn/info/1192/16068.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "timeout_or_cache_miss",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验通知公告：第 2 页有挑战杯校内预选赛结果公示，正文未观测到附件；已登记来源 resources（默认停用），暂不开放附件主机",
    },
    {
      collegeId: "environment",
      collegeName: "环境学院",
      sourceId: "college-environment",
      officialUrl: "https://hjxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "environment-channel-1",
          channelUrl: "https://hjxy.sicau.edu.cn/xwzx1/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "environment-channel-2",
          channelUrl: "https://hjxy.sicau.edu.cn/xwzx1/xshd.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "environment-channel-3",
          channelUrl: "https://hjxy.sicau.edu.cn/xsgz/cxcy.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://hjxy.sicau.edu.cn/info/1013/16303.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验通知公告：第 2 页有挑战杯校内预选赛与创新大赛网报通知；已登记来源 environment（默认停用）",
    },
    {
      collegeId: "economics",
      collegeName: "经济学院",
      sourceId: "college-economics",
      officialUrl: "https://jjxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "economics-channel-1",
          channelUrl: "https://jjxy.sicau.edu.cn/sylm/tzgg/xsl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "economics-channel-2",
          channelUrl: "https://jjxy.sicau.edu.cn/dtjs/txgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: [
        "https://jjxy.sicau.edu.cn/info/1074/23832.htm",
        "https://jjxy.sicau.edu.cn/info/1074/24882.htm",
      ],
      checkedAt: "2026-11-02",
      status: "pending",
      reason:
        "学生通知栏目已单独登记为默认停用来源 economics；本候选记录不授予运行核验或启用权限。来源启停、覆盖与批次观察须以管理端数据库元数据为准，其余候选栏目仍待核验。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-02 学生通知栏目 /sylm/tzgg/xsl.htm 登记为默认停用来源 economics；showVsbpdfIframe 的同源静态 PDF 作为附件复用受限解析与隐私检查，HTML 正文保持为空，不执行脚本。扫描件、名单与未核准地址保留人工处理；来源登记不表示已启用或两轮观察通过。人工入口 https://jjxy.sicau.edu.cn/sylm/tzgg/xsl.htm",
    },
    {
      collegeId: "management",
      collegeName: "管理学院",
      sourceId: "college-management",
      officialUrl: "https://glxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "management-channel-1",
          channelUrl: "https://glxy.sicau.edu.cn/ggl/xsl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://glxy.sicau.edu.cn/info/1076/14932.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 核验学生类栏目：第 2 页有职业规划大赛、挑战杯院内预选赛通知；列表只有「月-日 时:分」无年份，日期以正文为准；已登记来源 management（默认停用）",
    },
    {
      collegeId: "agricultural-engineering",
      collegeName: "农业工程学院",
      sourceId: "college-agricultural-engineering",
      officialUrl: "https://nygcxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "agricultural-engineering-channel-1",
          channelUrl: "https://nygcxy.sicau.edu.cn/xsgz/cxcy.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://nygcxy.sicau.edu.cn/info/1621/3841.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验通知公告 /index/tzgg.htm：当届职业规划大赛通知与团员名单公示并存，列表日期在 time，附件在 footer.article-links；已登记来源 agricultural-engineering（默认停用）。原候选栏目 /xsgz/cxcy.htm 只有 3 条获奖新闻，未作为采集入口",
    },
    {
      collegeId: "food-science",
      collegeName: "食品学院",
      sourceId: "college-food-science",
      officialUrl: "https://spxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "food-science-channel-1",
          channelUrl: "https://spxy.sicau.edu.cn/xsgz/xsdt.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://spxy.sicau.edu.cn/info/1021/151151.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "timeout_or_cache_miss",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验通知公告 /index/tzgg.htm：当届泡菜创意技能比赛、食品学科专业竞赛复赛与班规设计大赛并存，列表行无 id、标题与日期同在一个 a 内；已登记来源 food-science（默认停用）。原候选栏目 /xsgz/xsdt.htm 为学生动态新闻",
    },
    {
      collegeId: "science",
      collegeName: "理学院",
      sourceId: "college-science",
      officialUrl: "https://lixueyuan.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "science-channel-1",
          channelUrl: "https://lixueyuan.sicau.edu.cn/xwjtz/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "science-channel-2",
          channelUrl: "https://lixueyuan.sicau.edu.cn/xsgz/xsgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://lixueyuan.sicau.edu.cn/info/1071/20303.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "timeout_or_cache_miss",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 已按实站列表、分页、正文和附件主机核验，登记为可执行来源 science（默认停用）；启用仍需管理端登记栏目核验",
    },
    {
      collegeId: "life-science",
      collegeName: "生命科学学院",
      sourceId: "life-sciences",
      officialUrl: "https://smkx.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "life-science-channel-1",
          channelUrl: "https://smkx.sicau.edu.cn/xwjtz/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://smkx.sicau.edu.cn/info/1061/28771.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "保留旧 sourceId life-sciences 及其运行、游标、恢复链",
    },
    {
      collegeId: "mechanical-electrical",
      collegeName: "机电学院",
      sourceId: "college-mechanical-electrical",
      officialUrl: "https://jdxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "mechanical-electrical-channel-1",
          channelUrl: "https://jdxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "mechanical-electrical-channel-2",
          channelUrl: "https://jdxy.sicau.edu.cn/xsgz/dtjs.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://jdxy.sicau.edu.cn/info/1702/43591.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验通知公告 /index/tzgg.htm：第 2 页有大学生职业规划大赛通知、挑战杯院内初赛与机械创新设计大赛结果公示，正文 4 个同源附件；已登记来源 mechanical-electrical（默认停用）",
    },
    {
      collegeId: "information-engineering",
      collegeName: "信息工程学院",
      sourceId: "information-engineering",
      officialUrl: "https://xxgc.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "information-engineering-channel-1",
          channelUrl: "https://xxgc.sicau.edu.cn/xygl/tz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "information-engineering-channel-2",
          channelUrl: "https://xxgc.sicau.edu.cn/xwzx/xgzx.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://xxgc.sicau.edu.cn/info/1043/18354.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "",
    },
    {
      collegeId: "water-conservancy",
      collegeName: "水利水电学院",
      sourceId: "college-water-conservancy",
      officialUrl: "https://slsd.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "water-conservancy-channel-1",
          channelUrl: "https://slsd.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "water-conservancy-channel-2",
          channelUrl: "https://slsd.sicau.edu.cn/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "water-conservancy-channel-3",
          channelUrl: "https://slsd.sicau.edu.cn/xsgca/txdt.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://slsd.sicau.edu.cn/info/1012/15235.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验通知公告 /tzgg.htm：当届职业规划大赛预通知、工程测量技能大赛通知与挑战杯院内选拔公示并存，列表带摘要、日期在 .meta-date，附件在 .article-attachments；已登记来源 water-conservancy（默认停用）",
    },
    {
      collegeId: "humanities",
      collegeName: "人文学院",
      sourceId: "college-humanities",
      officialUrl: "https://rwy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "humanities-channel-1",
          channelUrl: "https://rwy.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "humanities-channel-2",
          channelUrl: "https://rwy.sicau.edu.cn/index/tz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "humanities-channel-3",
          channelUrl: "https://rwy.sicau.edu.cn/index/txgz/pphd.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://rwy.sicau.edu.cn/info/1173/27768.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验通知公告 /index/tz.htm（首页「通知公告」更多入口）：当届班徽班训设计大赛、国学经典诵读大赛通知与拟发展团员名单公示并存，列表日期为「年月日」整串、正文标题在自定义标签 p2；已登记来源 humanities（默认停用）",
    },
    {
      collegeId: "public-administration",
      collegeName: "公共管理学院",
      sourceId: "college-public-administration",
      officialUrl: "https://fpa.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "public-administration-channel-1",
          channelUrl: "https://fpa.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "public-administration-channel-2",
          channelUrl: "https://fpa.sicau.edu.cn/sylm/tzgg/xsl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "public-administration-channel-3",
          channelUrl: "https://fpa.sicau.edu.cn/dtjs/txgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://fpa.sicau.edu.cn/info/1007/8680.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-01 核验学生类 /sylm/tzgg/xsl.htm：当届「职等你来」人力资源管理技能竞赛、班徽班训设计大赛与挑战杯校内预选赛并存；沿用旧版表格分页（无 .p_pages，第 2 页起「上页」由 span 变 a）；已登记来源 public-administration（默认停用）",
    },
    {
      collegeId: "law",
      collegeName: "法学院",
      sourceId: "college-law",
      officialUrl: "https://fxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "law-channel-1",
          channelUrl: "https://fxy.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "law-channel-2",
          channelUrl: "https://fxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "law-channel-3",
          channelUrl: "https://fxy.sicau.edu.cn/dqgz/txgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://fxy.sicau.edu.cn/info/1045/8432.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "timeout_or_internal_error",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "",
    },
    {
      collegeId: "sports",
      collegeName: "体育学院",
      sourceId: "college-sports",
      officialUrl: "https://ytxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "sports-channel-1",
          channelUrl: "https://ytxy.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "sports-channel-2",
          channelUrl: "https://ytxy.sicau.edu.cn/kwty.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "sports-channel-3",
          channelUrl: "https://ytxy.sicau.edu.cn/kwty/xyhzl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "sports-channel-4",
          channelUrl: "https://ytxy.sicau.edu.cn/zgzj/hdxx.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "sports-channel-5",
          channelUrl: "https://ytxy.sicau.edu.cn/dxty/tzjkcs.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://ytxy.sicau.edu.cn/info/1095/21874.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "timeout_or_cache_miss_or_inaccessible",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "",
    },
    {
      collegeId: "arts-media",
      collegeName: "艺术与传媒学院",
      sourceId: "college-arts-media",
      officialUrl: "https://yscm.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "arts-media-channel-1",
          channelUrl: "https://yscm.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "arts-media-channel-2",
          channelUrl: "https://yscm.sicau.edu.cn/qt/tzgg/xsl.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "arts-media-channel-3",
          channelUrl: "https://yscm.sicau.edu.cn/xsgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://yscm.sicau.edu.cn/info/1053/18211.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-10-31 已按实站列表、分页、正文和附件主机核验，登记为可执行来源 arts-media（默认停用）；启用仍需管理端登记栏目核验",
    },
    {
      collegeId: "architecture-planning",
      collegeName: "建筑与城乡规划学院",
      sourceId: "college-architecture-planning",
      officialUrl: "https://jg.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "architecture-planning-channel-1",
          channelUrl: "https://jg.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "architecture-planning-channel-2",
          channelUrl: "https://jg.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "architecture-planning-channel-3",
          channelUrl: "https://jg.sicau.edu.cn/dtgz/txgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://jg.sicau.edu.cn/info/1059/9568.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "",
    },
    {
      collegeId: "civil-engineering",
      collegeName: "土木工程学院",
      sourceId: "college-civil-engineering",
      officialUrl: "https://tmgcxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "civil-engineering-channel-1",
          channelUrl: "https://tmgcxy.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "civil-engineering-channel-2",
          channelUrl: "https://tmgcxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "civil-engineering-channel-3",
          channelUrl: "https://tmgcxy.sicau.edu.cn/txgz.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://tmgcxy.sicau.edu.cn/info/1046/10774.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "",
    },
    {
      collegeId: "business-tourism",
      collegeName: "商旅学院",
      sourceId: "college-business-tourism",
      officialUrl: "https://slxy.sicau.edu.cn/",
      candidateChannels: [
        {
          channelId: "business-tourism-channel-1",
          channelUrl: "https://slxy.sicau.edu.cn/",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "business-tourism-channel-2",
          channelUrl: "https://slxy.sicau.edu.cn/index/tzgg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "business-tourism-channel-3",
          channelUrl: "https://slxy.sicau.edu.cn/dtjs/txgz1/txdt2.htm",
          status: "pending_full_validation",
          enabled: false,
        },
        {
          channelId: "business-tourism-channel-4",
          channelUrl: "https://slxy.sicau.edu.cn/dtjs/txgz1/zzjg.htm",
          status: "pending_full_validation",
          enabled: false,
        },
      ],
      sampleNoticeUrls: ["https://slxy.sicau.edu.cn/info/1053/15697.htm"],
      checkedAt: "2026-10-28",
      status: "pending",
      reason:
        "研究记录未完成 DOM 解析、分页完整性、发布日期、附件链接及站点访问安全核验；候选栏目保持关闭，不进入可执行来源或网络白名单。页面返回文本不等于解析契约已验证。",
      observations: {
        homePageOutcome: "text_read",
        candidateListsOutcome: "text_read",
        sampleArticlesOutcome: "text_read",
        pagination: "not_verified",
        dates: "not_verified",
        attachmentsAndHosts: "not_verified",
        robotsDnsTls: "not_tested",
      },
      note: "2026-11-02 核验已注册的 index/tzgg.htm：9条，分页无可点击链接；来源 business-tourism 默认停用。另核团学动态 txdt2.htm 前3页及摄影征集正文，样本是活动回顾，未取得当届报名正例，保持未注册；组织机构 zzjg.htm 也不是已验证赛事列表。当前单页与这次抽样均不证明全院首年历史完整覆盖。",
    },
  ] as const;
