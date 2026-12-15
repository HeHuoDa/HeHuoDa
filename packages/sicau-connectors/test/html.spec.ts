import {
  decodeHtml,
  extractArticle,
  extractList,
  isCompetitionNotice,
  containsApplicantList,
  containsPersonalNameList,
  sources,
  channelById,
  validateSource,
  publishedDate,
  collegeVerificationCandidates,
  inspectSinglePage,
} from "../dist/notices/index.js";

import {
  informationList,
  lifeList,
  informationArticle,
  lifeArticle,
  lifeArticleCurrent,
  scienceList,
  scienceArticle,
  artsMediaList,
  artsMediaArticle,
  agricultureList,
  agricultureArticle,
  animalScienceList,
  animalScienceArticle,
  veterinaryList,
  veterinaryArticle,
  grasslandList,
  grasslandArticle,
  fisheriesList,
  fisheriesArticle,
  forestryList,
  forestryArticle,
  horticultureList,
  horticultureArticle,
  landscapeList,
  landscapeArticle,
  resourcesList,
  resourcesArticle,
  environmentList,
  environmentArticle,
  managementList,
  managementArticle,
  agriculturalEngineeringList,
  agriculturalEngineeringArticle,
  foodScienceList,
  foodScienceArticle,
  mechanicalElectricalList,
  mechanicalElectricalArticle,
  waterConservancyList,
  waterConservancyArticle,
  humanitiesList,
  humanitiesArticle,
  publicAdministrationList,
  publicAdministrationArticle,
  lawList,
  lawArticle,
  sportsList,
  sportsArticle,
  architectureList,
  architectureArticle,
  civilList,
  civilArticle,
  businessTourismList,
  businessTourismArticle,
} from "./fixtures.js";

describe("来源适配器的离线页面", () => {
  it("经济学院学生通知栏目登记但默认停用，解析列表分页和内嵌PDF正反例", () => {
    const source = sources.find((s) => s.id === "economics")!;
    expect(source).toBeDefined();
    expect(source.legacyDefaultEnabled).toBeUndefined();
    const page = `<ul><li id="line_u9_0"><span>2026-09-08</span><a href="../../info/1074/23832.htm" title="挑战杯竞赛院内预选赛通知">挑战杯竞赛院内预选赛通知</a></li><li id="line_u9_1"><span>2026-10-08</span><a href="../../info/1074/24882.htm">新生班团委选举通知</a></li></ul><span class="p_pages"><a href="xsl/4.htm">下页</a></span>`;
    expect(extractList(page, source.listUrl, source)).toMatchObject({
      next: "https://jjxy.sicau.edu.cn/sylm/tzgg/xsl/4.htm",
      items: [{ publishedAt: "2026-09-08" }, { publishedAt: "2026-10-08" }],
    });
    for (const title of ["挑战杯竞赛院内预选赛通知", "新生班团委选举通知"]) {
      expect(
        extractArticle(
          `<form name="_newscontent_fromname"><div><h1>${title}</h1><p>2026-09-08 作者：学院</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/rules.pdf","800","1000");</script></div></div></form>`,
          "https://jjxy.sicau.edu.cn/info/1074/23832.htm",
          source,
        ),
      ).toMatchObject({
        title,
        publishedAt: "2026-09-08",
        text: "",
        attachments: [
          { title, url: "https://jjxy.sicau.edu.cn/__local/A/BB/CC/rules.pdf" },
        ],
      });
    }
  });
  it("内嵌PDF只登记已核准同源静态地址，不伪造HTML正文", () => {
    const source = {
      ...sources[0],
      attachmentPaths: ["^/__local/[A-Za-z0-9_/]+\\.pdf$"],
    };
    const page = (script: string) =>
      `<h1 class="page-title">数学建模竞赛通知</h1><div class="news-body"><div id="vsb_content"><div class="v_news_content"><p><script>${script}</script></p></div></div></div><div class="news-meta"><time>2026-11-02</time></div>`;
    const article = extractArticle(
      page('showVsbpdfIframe("/__local/A/rules.pdf","800","1000");'),
      source.listUrl,
      source,
    );
    expect(article).toMatchObject({
      text: "",
      paragraphs: [],
      publishedAt: "2026-11-02",
      attachments: [
        {
          title: "数学建模竞赛通知",
          url: "https://xxgc.sicau.edu.cn/__local/A/rules.pdf",
        },
      ],
    });
    for (const script of [
      'showVsbpdfIframe("https://other.test/__local/rules.pdf","800");',
      'showVsbpdfIframe("/private/rules.pdf","800");',
      'showVsbpdfIframe("/__local/rules.pdf" + token,"800");',
      'showVsbpdfIframe(getPdfUrl(),"800");',
      'showVsbpdfIframe("/__local/rules.jpg","800");',
    ])
      expect(() =>
        extractArticle(page(script), source.listUrl, source),
      ).toThrow("正文为空");
    expect(() =>
      extractArticle(
        page('showVsbpdfIframe("/__local/A/rules.pdf","800");'),
        source.listUrl,
        sources[0],
      ),
    ).toThrow("正文为空");
  });
  it("仓库日期规则仍要求完整合法年月日，缺年与不存在的日期保持未知", () => {
    expect(
      publishedDate("发布时间：20261028", "(20\\d{2})(\\d{2})(\\d{2})"),
    ).toBe("2026-10-28");
    expect(publishedDate("20260230", "(20\\d{2})(\\d{2})(\\d{2})")).toBeNull();
    expect(publishedDate("10-28")).toBeNull();
  });
  it("列表日期分块顺序不同时用命名组，缺组配置在加载时拒绝", () => {
    expect(
      publishedDate(
        "22\n2026-03",
        "(?<day>\\d{1,2})\\s*(?<year>20\\d{2})\\s*-\\s*(?<month>\\d{1,2})",
      ),
    ).toBe("2026-03-22");
    const source = sources[2];
    const channel = channelById(source);
    expect(() =>
      validateSource({
        ...source,
        channels: [{ ...channel, listDatePattern: "(?<day>\\d{1,2})" }],
      }),
    ).toThrow("配置");
  });
  it.each(["query", "path"] as const)(
    "复用%s页码分页规则，保持业务参数且不猜缺失日期",
    (kind) => {
      const pagination =
        kind === "query"
          ? {
              mode: "numbered" as const,
              current: ".current",
              total: ".total",
              target: { kind: "query" as const, parameter: "page" },
            }
          : {
              mode: "numbered" as const,
              current: ".current",
              total: ".total",
              target: {
                kind: "path" as const,
                template: "/xygl/tz/{page}.htm",
              },
            };
      const source = {
        ...sources[0],
        channels: [{ ...sources[0].channels[0], pagination }],
      };
      const html = informationList.replace(
        '<a href="tz/3.htm">下页</a>',
        '<span class="current">1</span><span class="total">3</span>',
      );
      expect(
        extractList(html, source.listUrl + "?edition=2026", source).next,
      ).toBe(
        kind === "query"
          ? source.listUrl + "?edition=2026&page=2"
          : "https://xxgc.sicau.edu.cn/xygl/tz/2.htm?edition=2026",
      );
      expect(() =>
        extractList(
          html.replace(">3</span>", ">bad</span>"),
          source.listUrl,
          source,
        ),
      ).toThrow("页码");
    },
  );
  it("发布配置拒绝重复栏目、越域入口、无界路径与未实现适配器", () => {
    const source = sources[0];
    const channel = channelById(source);
    expect(() => validateSource(source)).not.toThrow();
    for (const broken of [
      { ...source, channels: [channel, channel] },
      {
        ...source,
        channels: [{ ...channel, listUrl: "https://evil.test/list" }],
      },
      { ...source, channels: [{ ...channel, listPath: ".*" }] },
      { ...source, channels: [{ ...channel, noticePath: "[" }] },
      { ...source, defaultChannelId: "missing" },
      { ...source, listUrl: "https://xxgc.sicau.edu.cn/other.htm" },
    ])
      expect(() => validateSource(broken)).toThrow("配置");
  });
  it("下一页跳出注册栏目路径及自循环均明确失败", () => {
    for (const next of ["/admin/login", sources[0].listUrl])
      expect(() =>
        extractList(
          informationList.replace("tz/3.htm", next),
          sources[0].listUrl,
          sources[0],
        ),
      ).toThrow(/分页|路径/);
  });
  it("仅显式空态标记可确认空栏目，选择器失效和拦截页仍失败", () => {
    const source = {
      ...sources[0],
      channels: [
        {
          ...channelById(sources[0]),
          selectors: {
            ...channelById(sources[0]).selectors,
            empty: ".confirmed-empty",
          },
        },
      ],
    };
    expect(
      extractList(
        '<div class="confirmed-empty">暂无通知</div><div class="p_pages"></div>',
        source.listUrl,
        source,
      ),
    ).toEqual({ items: [], next: null });
    expect(() =>
      extractList(
        '<div class="confirmed-empty">暂无通知</div>',
        source.listUrl,
        source,
      ),
    ).toThrow("分页");
    expect(() =>
      extractList(
        '<h1>请输入验证码</h1><div class="confirmed-empty"></div><div class="p_pages"></div>',
        source.listUrl,
        source,
      ),
    ).toThrow("拦截");
  });
  it("一个站的第二栏目仅靠配置解析列表、正文和分页，无学院名称分支", () => {
    const channel = {
      ...channelById(sources[0]),
      id: "student-competitions",
      listUrl: "https://xxgc.sicau.edu.cn/students/contests.htm",
      listPath: "^/students/(?:contests\\.htm|contests/\\d+\\.htm)$",
      selectors: {
        ...channelById(sources[0]).selectors,
        rows: ".contest-row",
        link: "a.notice",
        date: ".date",
        title: "h2",
        content: ".body",
        meta: ".published",
        attachments: ".body",
      },
    };
    const source = {
      ...sources[0],
      id: "synthetic-college",
      channels: [...sources[0].channels, channel],
    };
    const page = extractList(
      '<div class="contest-row"><a class="notice" href="/info/1/2.htm?id=7&utm_source=x">2026测试竞赛</a><span class="date">2026年10月28日</span></div><div class="p_pages"><a href="contests/2.htm">下一页</a></div>',
      channel.listUrl,
      source,
      channel.id,
    );
    expect(page).toEqual({
      items: [
        {
          url: "https://xxgc.sicau.edu.cn/info/1/2.htm?id=7",
          title: "2026测试竞赛",
          publishedAt: "2026-10-28",
        },
      ],
      next: "https://xxgc.sicau.edu.cn/students/contests/2.htm",
    });
    const article = extractArticle(
      '<h2>2026测试竞赛</h2><div class="published">2026-10-28</div><div class="body"><p>本届竞赛面向全校在校学生开放，请同学们按通知规定时间报名。</p></div>',
      page.items[0].url,
      source,
      channel.id,
    );
    expect(article).toMatchObject({
      title: "2026测试竞赛",
      publishedAt: "2026-10-28",
    });
  });
  it("稳定来源映射目录学院，旧调用仍使用原默认栏目", () => {
    expect(sources[1].id).toBe("life-sciences");
    expect(sources[1].collegeId).toBe("life-science");
    expect(channelById(sources[1]).listUrl).toBe(sources[1].listUrl);
    expect(() => channelById(sources[1], "unknown")).toThrow("栏目");
  });
  it("混合列表跳过站外转载并保留合法通知及跳过原因", () => {
    const external = informationList.replace(
      "../info/1043/100.htm",
      "https://jiaowu.sicau.edu.cn/info/1/123.htm",
    );
    const page = extractList(
      informationList + external,
      sources[0].listUrl,
      sources[0],
    );
    expect(page.items).toHaveLength(1);
    expect(page).toMatchObject({
      skipped: [
        expect.objectContaining({ reason: expect.stringContaining("白名单") }),
      ],
    });
  });
  it("普通学术新闻不进入竞赛候选，报名者信息不采集", () => {
    expect(isCompetitionNotice("学院学术报告通知")).toBe(false);
    expect(isCompetitionNotice("程序设计竞赛报名通知")).toBe(true);
    expect(containsApplicantList("程序设计竞赛报名人员名单")).toBe(true);
    expect(containsApplicantList("竞赛参赛名单")).toBe(true);
    expect(containsApplicantList("报名信息汇总表")).toBe(true);
    // 「准确、完整填写报名信息」是报名说明，不是报名者名单。
    expect(
      containsApplicantList(
        "请在大赛平台准确、完整填写报名信息，并上传参赛材料",
      ),
    ).toBe(false);
  });
  it("评优、奖助学金与拟发展公示同样按个人名单跳过", () => {
    for (const title of [
      "2026年环境学院秋季发展对象名单公示",
      "学院关于2026-2027学年第一学期拟发展团员名单的公示",
      "资源学院关于2025-2026学年度“优秀学生干部奖学金”拟评结果的公示",
      "关于2026-2027学年国家助学金拟评名单的公示",
      "管理学院2025-2026学年度“优秀学生”“优秀学生干部”拟评名单公示",
    ])
      expect(containsPersonalNameList(title)).toBe(true);
    // 这些标题不是逐条列人名的名单，名字规则不能误伤；它们是否进入候选由分类决定。
    for (const title of [
      "资源学院关于第二十届“挑战杯”全国大学生课外学术科技作品竞赛校内预选赛项目结果公示",
      "关于组织开展2025—2026学年创新创业典型评选工作的通知",
      "关于2025-2026学年度本科生“优秀学生标兵”遴选推荐的通知",
      "环境学院关于评定2026-2027学年国家助学金的通知",
      "关于举办风景园林学院大学生职业规划大赛的预通知",
    ])
      expect(containsPersonalNameList(title)).toBe(false);
  });
  it("正文外的官方附件列表仍记录链接，不读取附件内容", () => {
    const html =
      '<div class="pageArticle"><div class="gp-article">' +
      lifeArticle +
      '</div><div class="articleBottom"><ul><li><a href="/system/_content/download.jsp?id=1">规则.docx</a></li></ul></div></div>';
    expect(
      extractArticle(html, sources[1].listUrl, sources[1]).attachments,
    ).toHaveLength(2);
  });
  it("生命科学学院兼容实站无数字后缀的正文容器", () => {
    const article = extractArticle(
      lifeArticle.replace('id="vsb_content_4"', 'id="vsb_content"'),
      "https://smkx.sicau.edu.cn/info/1061/29421.htm",
      sources[1],
    );
    expect(article.title).toBe("2026年测试竞赛报名通知");
    expect(article.publishedAt).toBe("2026-10-08");
    expect(article.text).toContain("参赛对象：全校学生");
    expect(article.attachments).toHaveLength(1);
  });
  it("两站处理相对通知链接、分页及不同日期精度，不根据月份猜年份", () => {
    expect(
      extractList(informationList, sources[0].listUrl, sources[0]),
    ).toEqual({
      items: [
        {
          url: "https://xxgc.sicau.edu.cn/info/1043/100.htm",
          title: "2026年测试竞赛报名通知",
          publishedAt: null,
        },
      ],
      next: "https://xxgc.sicau.edu.cn/xygl/tz/3.htm",
    });
    expect(extractList(lifeList, sources[1].listUrl, sources[1])).toEqual({
      items: [
        {
          url: "https://smkx.sicau.edu.cn/info/1061/100.htm",
          title: "普通学术新闻",
          publishedAt: "2026-10-08",
        },
      ],
      next: "https://smkx.sicau.edu.cn/xwjtz/tzgg/92.htm",
    });
    expect(
      extractList(
        informationList
          .replace("tz/3.htm", "2.htm")
          .replace("../info/", "../../info/"),
        "https://xxgc.sicau.edu.cn/xygl/tz/3.htm",
        sources[0],
      ).next,
    ).toBe("https://xxgc.sicau.edu.cn/xygl/tz/2.htm");
  });
  it.each([
    [sources[0], informationArticle],
    [sources[1], lifeArticle],
  ] as const)("正文证据、日期和附件保留，剔除脚本", (source, html) => {
    const article = extractArticle(
      html,
      `https://${source.host}/info/1/100.htm`,
      source,
    );
    expect(article.publishedAt).toBe("2026-10-08");
    expect(article.text).toContain("报名截止：2026年10月20日24:00");
    expect(article.text).not.toContain("危险脚本");
    expect(article.attachments).toEqual([
      {
        title: "附件：规则.docx",
        url: `https://${source.host}/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1`,
      },
    ]);
  });
  it("置顶与不规则日期保留全部通知，不在老日期处截断", () => {
    const body = lifeList.replace(
      "</ul>",
      `<li><a class="gp-m15" href="../info/1061/101.htm"><h3>置顶旧通知</h3><span class="news-time">2025-01-01</span></a></li><li><a class="gp-m15" href="../info/1061/102.htm"><h3>新通知</h3><span class="news-time">2026-10-09</span></a></li></ul>`,
    );
    expect(
      extractList(body, sources[1].listUrl, sources[1]).items.map(
        (i) => i.publishedAt,
      ),
    ).toEqual(["2026-10-08", "2025-01-01", "2026-10-09"]);
  });
  it("选择器变化、空正文和危险通知链接报告失败", () => {
    expect(() =>
      extractList("<html>空页</html>", sources[0].listUrl, sources[0]),
    ).toThrow("列表");
    expect(() =>
      extractList(
        informationList.replace("../info/1043/100.htm", "https://127.0.0.1/a"),
        sources[0].listUrl,
        sources[0],
      ),
    ).toThrow("白名单");
    expect(() =>
      extractArticle(
        informationArticle.replace(/<p>.*?<\/p>/gs, ""),
        sources[0].listUrl,
        sources[0],
      ),
    ).toThrow("正文");
    expect(() =>
      extractArticle(
        informationArticle.replace("vsb_content", "new_content"),
        sources[0].listUrl,
        sources[0],
      ),
    ).toThrow("选择器");
  });
  it("按 meta/响应头解码 UTF-8 和 GB18030，坏编码明确失败", () => {
    expect(
      decodeHtml(new TextEncoder().encode("<meta charset=utf-8>中文")),
    ).toContain("中文");
    expect(
      decodeHtml(
        Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]),
        "text/html; charset=gb18030",
      ),
    ).toBe("中文");
    expect(() =>
      decodeHtml(Uint8Array.from([0xff]), "text/html; charset=utf-8"),
    ).toThrow("编码");
  });
  it("四院试点新增来源默认停用，沿用已核验来源的附件主机口径", () => {
    const [science, artsMedia] = [sources[2], sources[3]];
    expect(science).toMatchObject({
      id: "science",
      collegeId: "science",
      host: "lixueyuan.sicau.edu.cn",
    });
    expect(artsMedia).toMatchObject({
      id: "arts-media",
      collegeId: "arts-media",
      host: "yscm.sicau.edu.cn",
    });
    for (const source of [science, artsMedia]) {
      expect(source.legacyDefaultEnabled).toBeUndefined();
      expect(source.attachmentPaths).toEqual([
        "^/system/_content/download\\.jsp$",
      ]);
      expect(source.channels).toHaveLength(1);
      expect(() => validateSource(source)).not.toThrow();
    }
  });
  it("理学院列表区分置顶旧通知与当届通知，正文和附件按配置解析", () => {
    expect(extractList(scienceList, sources[2].listUrl, sources[2])).toEqual({
      items: [
        {
          url: "https://lixueyuan.sicau.edu.cn/info/1071/100.htm",
          title: "【置顶】2025年旧竞赛报名通知",
          publishedAt: "2025-03-06",
        },
        {
          url: "https://lixueyuan.sicau.edu.cn/info/1071/101.htm",
          title: "2026年测试竞赛报名通知",
          publishedAt: "2026-09-22",
        },
      ],
      next: "https://lixueyuan.sicau.edu.cn/xwjtz/tzgg/6.htm",
    });
    const article = extractArticle(
      scienceArticle,
      "https://lixueyuan.sicau.edu.cn/info/1071/101.htm",
      sources[2],
    );
    expect(article).toMatchObject({
      title: "2026年测试竞赛报名通知",
      publishedAt: "2026-09-22",
    });
    expect(article.text).toContain("报名截止：2026年10月20日24:00");
    expect(article.attachments).toHaveLength(1);
  });
  it("艺术与传媒学院列表标题取 title 属性，正文容器外的附件仍记录", () => {
    expect(extractList(artsMediaList, sources[3].listUrl, sources[3])).toEqual({
      items: [
        {
          url: "https://yscm.sicau.edu.cn/info/1053/99.htm",
          title: "【置顶】旧交流项目招生简章",
          publishedAt: "2023-05-06",
        },
        {
          url: "https://yscm.sicau.edu.cn/info/1053/100.htm",
          title: "2026年测试竞赛报名通知",
          publishedAt: "2026-10-26",
        },
      ],
      next: "https://yscm.sicau.edu.cn/qt/tzgg/xsl/25.htm",
    });
    const article = extractArticle(
      artsMediaArticle,
      "https://yscm.sicau.edu.cn/info/1053/100.htm",
      sources[3],
    );
    expect(article).toMatchObject({
      title: "2026年测试竞赛报名通知",
      publishedAt: "2026-10-26",
    });
    expect(article.attachments.map((item) => item.title)).toEqual([
      "附件：规则.docx",
      "附件：报名表.xlsx",
    ]);
  });
  it("新增来源的分页仍拒绝越界路径与自循环", () => {
    for (const next of ["/admin/login", sources[2].listUrl])
      expect(() =>
        extractList(
          scienceList.replace("tzgg/6.htm", next),
          sources[2].listUrl,
          sources[2],
        ),
      ).toThrow(/分页|路径/);
    expect(() =>
      extractList(
        artsMediaList.replace("xsl/25.htm", "/qt/tzgg/xsl.htm"),
        sources[3].listUrl,
        sources[3],
      ),
    ).toThrow(/分页|路径/);
  });
  it("批次一新增六院默认停用，列表与正文按各自模板解析", () => {
    const cases = [
      {
        id: "agriculture",
        list: agricultureList,
        article: agricultureArticle,
        listDate: "2026-03-22",
        articleDate: "2026-03-22",
        attachments: 1,
        next: "https://nxy.sicau.edu.cn/sqyr1/cxcy/2.htm",
        skipped: 0,
      },
      {
        id: "animal-science",
        list: animalScienceList,
        article: animalScienceArticle,
        listDate: "2026-10-22",
        articleDate: "2026-10-22",
        attachments: 1,
        next: null,
        skipped: 0,
      },
      {
        id: "veterinary-medicine",
        list: veterinaryList,
        article: veterinaryArticle,
        listDate: "2026-10-28",
        articleDate: "2026-10-28",
        attachments: 1,
        next: "https://dyy.sicau.edu.cn/xwzx1/tzgg/9.htm",
        skipped: 0,
      },
      {
        id: "grassland-science",
        list: grasslandList,
        article: grasslandArticle,
        listDate: null,
        articleDate: "2026-10-09",
        attachments: 1,
        next: "https://cgst.sicau.edu.cn/index/tzgg/xsl/52.htm",
        skipped: 1,
      },
      {
        id: "fisheries",
        list: fisheriesList,
        article: fisheriesArticle,
        listDate: "2026-10-22",
        articleDate: "2026-10-22",
        attachments: 1,
        next: "https://scxy.sicau.edu.cn/index/tzgg/2.htm",
        skipped: 0,
      },
      {
        id: "forestry",
        list: forestryList,
        article: forestryArticle,
        listDate: "2026-05-09",
        articleDate: "2026-10-22",
        attachments: 1,
        next: "https://lxy.sicau.edu.cn/index/tzgg/27.htm",
        skipped: 0,
      },
    ];
    for (const entry of cases) {
      const source = sources.find((item) => item.id === entry.id)!;
      expect(source.collegeId).toBe(entry.id);
      expect(source.legacyDefaultEnabled).toBeUndefined();
      expect(source.channels).toHaveLength(1);
      expect(() => validateSource(source)).not.toThrow();
      const page = extractList(entry.list, source.listUrl, source);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.listDate,
      });
      expect(page.next).toBe(entry.next);
      expect(page.skipped ?? []).toHaveLength(entry.skipped);
      const article = extractArticle(entry.article, page.items[0].url, source);
      expect(article).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.articleDate,
      });
      expect(article.text).toContain("报名截止：2026年10月20日24:00");
      expect(article.attachments).toHaveLength(entry.attachments);
    }
  });
  it("草业科技学院把站外转载记为跳过原因，不当作采集失败", () => {
    const source = sources.find((item) => item.id === "grassland-science")!;
    const page = extractList(grasslandList, source.listUrl, source);
    expect(page.skipped).toEqual([
      expect.objectContaining({ reason: expect.stringContaining("白名单") }),
    ]);
  });
  it("批次二新增五院默认停用，列表与正文按各自模板解析", () => {
    const cases = [
      {
        id: "horticulture",
        list: horticultureList,
        article: horticultureArticle,
        listDate: "2026-10-21",
        articleDate: "2026-10-21",
        attachments: 1,
        items: 2,
        next: "https://yyx.sicau.edu.cn/xyxw/xytz/1.htm",
      },
      {
        id: "landscape-architecture",
        list: landscapeList,
        article: landscapeArticle,
        listDate: null,
        articleDate: "2026-11-09",
        attachments: 1,
        items: 2,
        next: "https://fjylxy.sicau.edu.cn/index/tzgg/2.htm",
      },
      {
        id: "resources",
        list: resourcesList,
        article: resourcesArticle,
        listDate: "2026-10-16",
        articleDate: "2026-10-16",
        attachments: 0,
        items: 1,
        next: "https://zyxy.sicau.edu.cn/sy/tzgg/64.htm",
      },
      {
        id: "environment",
        list: environmentList,
        article: environmentArticle,
        listDate: "2026-09-20",
        articleDate: "2026-09-20",
        attachments: 1,
        items: 1,
        next: "https://hjxy.sicau.edu.cn/xwzx1/tzgg/6.htm",
      },
      {
        id: "management",
        list: managementList,
        article: managementArticle,
        listDate: null,
        articleDate: "2026-10-18",
        attachments: 1,
        items: 1,
        next: "https://glxy.sicau.edu.cn/ggl/xsl/37.htm",
      },
    ];
    for (const entry of cases) {
      const source = sources.find((item) => item.id === entry.id)!;
      expect(source.collegeId).toBe(entry.id);
      expect(source.legacyDefaultEnabled).toBeUndefined();
      expect(source.channels).toHaveLength(1);
      expect(() => validateSource(source)).not.toThrow();
      const page = extractList(entry.list, source.listUrl, source);
      expect(page.items).toHaveLength(entry.items);
      expect(page.items.at(-1)).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.listDate,
      });
      expect(page.next).toBe(entry.next);
      expect(page.skipped ?? []).toHaveLength(0);
      const article = extractArticle(
        entry.article,
        page.items.at(-1)!.url,
        source,
      );
      expect(article).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.articleDate,
      });
      expect(article.text).toContain("报名截止：2026年10月20日24:00");
      expect(article.attachments).toHaveLength(entry.attachments);
    }
  });
  it("园艺学院按命名组取「年-月」与「日」两块日期", () => {
    const source = sources.find((item) => item.id === "horticulture")!;
    const page = extractList(horticultureList, source.listUrl, source);
    expect(page.items.map((item) => item.publishedAt)).toEqual([
      "2025-12-29",
      "2026-10-21",
    ]);
  });
  it("风景园林学院改版至 /index/tzgg.htm，列表缺年份留空并拒绝旧入口与越界路径", () => {
    const source = sources.find(
      (item) => item.id === "landscape-architecture",
    )!;
    expect(source.listUrl).toBe("https://fjylxy.sicau.edu.cn/index/tzgg.htm");
    const page1 = extractList(landscapeList, source.listUrl, source);
    expect(page1.items.map((item) => item.publishedAt)).toEqual([null, null]);
    expect(page1.next).toBe("https://fjylxy.sicau.edu.cn/index/tzgg/2.htm");
    const page2Html = landscapeList
      .replaceAll("../info/", "../../info/")
      .replace('href="tzgg/2.htm">2', 'href="../tzgg.htm">1')
      .replace('href="tzgg/2.htm">下页', 'href="1.htm">下页');
    const page2 = extractList(
      page2Html,
      "https://fjylxy.sicau.edu.cn/index/tzgg/2.htm",
      source,
    );
    expect(page2.next).toBe("https://fjylxy.sicau.edu.cn/index/tzgg/1.htm");
    const page3 = extractList(
      page2Html.replace('<a href="1.htm">下页</a>', "<span>下页</span>"),
      "https://fjylxy.sicau.edu.cn/index/tzgg/1.htm",
      source,
    );
    expect(page3.next).toBeNull();
    const article = extractArticle(
      landscapeArticle,
      page1.items[1].url,
      source,
    );
    expect(article.publishedAt).toBe("2026-11-09");
    expect(article.attachments).toHaveLength(1);
    for (const badNext of ["/xwzx1/tzgg.htm", "/admin/login", source.listUrl])
      expect(() =>
        extractList(
          landscapeList.replaceAll("tzgg/2.htm", badNext),
          source.listUrl,
          source,
        ),
      ).toThrow(/分页|路径/);
    const offPath = extractList(
      landscapeList.replace("../info/1046/100.htm", "../xwzx1/100.htm"),
      source.listUrl,
      source,
    );
    expect(offPath.items).toHaveLength(1);
    expect(offPath.skipped).toEqual([
      expect.objectContaining({ reason: expect.stringContaining("白名单") }),
    ]);
  });
  it("管理学院列表只有月日没有年份，列表日期留空交由正文判定", () => {
    const source = sources.find((item) => item.id === "management")!;
    const page = extractList(managementList, source.listUrl, source);
    expect(page.items[0].publishedAt).toBeNull();
    expect(
      extractArticle(managementArticle, page.items[0].url, source).publishedAt,
    ).toBe("2026-10-18");
  });
  it("经济学院保留PDF人工处理说明，不因注册宣称运行覆盖", () => {
    expect(
      sources.find((source) => source.id === "economics")?.legacyDefaultEnabled,
    ).toBeUndefined();
    const candidate = collegeVerificationCandidates.find(
      (entry) => entry.collegeId === "economics",
    )!;
    expect(candidate.note).toContain("PDF");
  });
  it("生命科学学院正文改版后仍按通用容器与标题解析", () => {
    const source = sources[1];
    const article = extractArticle(
      lifeArticleCurrent,
      "https://smkx.sicau.edu.cn/info/1061/29521.htm",
      source,
    );
    expect(article).toMatchObject({
      title: "2026年测试竞赛报名通知",
      publishedAt: "2026-10-22",
    });
    expect(article.text).toContain("报名截止：2026年10月20日24:00");
  });
  it("批次三新增六院默认停用，列表与正文按各自模板解析", () => {
    const cases = [
      {
        id: "agricultural-engineering",
        list: agriculturalEngineeringList,
        article: agriculturalEngineeringArticle,
        listDate: "2026-10-30",
        articleDate: "2026-10-30",
        attachments: 1,
        next: "https://nygcxy.sicau.edu.cn/index/tzgg/4.htm",
      },
      {
        id: "food-science",
        list: foodScienceList,
        article: foodScienceArticle,
        listDate: "2026-10-29",
        articleDate: "2026-10-29",
        attachments: 1,
        next: "https://spxy.sicau.edu.cn/index/tzgg/12.htm",
      },
      {
        id: "mechanical-electrical",
        list: mechanicalElectricalList,
        article: mechanicalElectricalArticle,
        listDate: "2026-10-21",
        articleDate: "2026-10-21",
        attachments: 1,
        next: "https://jdxy.sicau.edu.cn/index/tzgg/52.htm",
      },
      {
        id: "water-conservancy",
        list: waterConservancyList,
        article: waterConservancyArticle,
        listDate: "2026-10-20",
        articleDate: "2026-10-20",
        attachments: 1,
        next: "https://slsd.sicau.edu.cn/tzgg/10.htm",
      },
      {
        id: "humanities",
        list: humanitiesList,
        article: humanitiesArticle,
        listDate: "2026-10-22",
        articleDate: "2026-10-22",
        attachments: 1,
        next: "https://rwy.sicau.edu.cn/index/tz/78.htm",
      },
      {
        id: "public-administration",
        list: publicAdministrationList,
        article: publicAdministrationArticle,
        listDate: "2026-10-29",
        articleDate: "2026-10-29",
        attachments: 1,
        next: "https://fpa.sicau.edu.cn/sylm/tzgg/xsl/16.htm",
      },
    ];
    for (const entry of cases) {
      const source = sources.find((item) => item.id === entry.id)!;
      expect(source.collegeId).toBe(entry.id);
      expect(source.legacyDefaultEnabled).toBeUndefined();
      expect(source.channels).toHaveLength(1);
      expect(source.attachmentPaths).toEqual(
        expect.arrayContaining(["^/system/_content/download\\.jsp$"]),
      );
      expect(() => validateSource(source)).not.toThrow();
      const page = extractList(entry.list, source.listUrl, source);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.listDate,
      });
      expect(page.next).toBe(entry.next);
      expect(page.skipped ?? []).toHaveLength(0);
      const article = extractArticle(entry.article, page.items[0].url, source);
      expect(article).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.articleDate,
      });
      expect(article.text).toContain("报名截止：2026年10月20日24:00");
      expect(article.attachments).toHaveLength(entry.attachments);
      expect(article.attachments[0].url).toContain(
        "/system/_content/download.jsp",
      );
    }
  });
  it("人文学院列表日期是「年月日」整串，正文标题在自定义标签 p2 内", () => {
    const source = sources.find((item) => item.id === "humanities")!;
    const page = extractList(humanitiesList, source.listUrl, source);
    expect(page.items[0].publishedAt).toBe("2026-10-22");
    const article = extractArticle(
      humanitiesArticle,
      page.items[0].url,
      source,
    );
    expect(article.title).toBe("2026年测试竞赛报名通知");
    expect(article.publishedAt).toBe("2026-10-22");
  });
  it("公共管理学院学生类栏目用旧版表格分页，没有 .p_pages 也能定位下页", () => {
    const source = sources.find((item) => item.id === "public-administration")!;
    expect(source.channels[0].selectors.pagination).not.toContain("p_pages");
    const page = extractList(publicAdministrationList, source.listUrl, source);
    expect(page.next).toBe("https://fpa.sicau.edu.cn/sylm/tzgg/xsl/16.htm");
  });
  it("批次四新增五院默认停用，列表与正文按各自模板解析", () => {
    const cases = [
      {
        id: "law",
        list: lawList,
        article: lawArticle,
        listDate: "2026-09-23",
        articleDate: "2026-10-20",
        attachments: 1,
        next: "https://fxy.sicau.edu.cn/index/tzgg/54.htm",
      },
      {
        id: "sports",
        list: sportsList,
        article: sportsArticle,
        listDate: "2026-10-28",
        articleDate: "2026-10-14",
        attachments: 1,
        next: "https://ytxy.sicau.edu.cn/qtlm/tzgg/3.htm",
      },
      {
        id: "architecture-planning",
        list: architectureList,
        article: architectureArticle,
        listDate: "2026-10-31",
        articleDate: "2026-10-27",
        attachments: 1,
        next: "https://jg.sicau.edu.cn/index/tzgg/12.htm",
      },
      {
        id: "civil-engineering",
        list: civilList,
        article: civilArticle,
        listDate: "2026-10-29",
        articleDate: "2026-10-23",
        attachments: 1,
        next: "https://tmgcxy.sicau.edu.cn/index/tzgg/5.htm",
      },
      {
        id: "business-tourism",
        list: businessTourismList,
        article: businessTourismArticle,
        listDate: "2026-10-20",
        articleDate: "2026-10-20",
        attachments: 1,
        next: null,
      },
    ];
    for (const entry of cases) {
      const source = sources.find((item) => item.id === entry.id)!;
      expect(source.collegeId).toBe(entry.id);
      expect(source.legacyDefaultEnabled).toBeUndefined();
      expect(source.channels).toHaveLength(1);
      expect(source.attachmentPaths).toEqual(
        expect.arrayContaining(["^/system/_content/download\\.jsp$"]),
      );
      expect(() => validateSource(source)).not.toThrow();
      const page = extractList(entry.list, source.listUrl, source);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.listDate,
      });
      expect(page.next).toBe(entry.next);
      expect(page.skipped ?? []).toHaveLength(0);
      const article = extractArticle(entry.article, page.items[0].url, source);
      expect(article).toMatchObject({
        title: "2026年测试竞赛报名通知",
        publishedAt: entry.articleDate,
      });
      expect(article.text).toContain("报名截止：2026年10月20日24:00");
      expect(article.attachments).toHaveLength(entry.attachments);
      expect(article.attachments[0].url).toContain(
        "/system/_content/download.jsp",
      );
    }
  });
  it("法学院列表的「快速链接」重复入口不产生第二条候选", () => {
    const source = sources.find((item) => item.id === "law")!;
    const page = extractList(lawList, source.listUrl, source);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].title).toBe("2026年测试竞赛报名通知");
  });
  it("体育学院正文附件同时出现在正文与文末列表时只按文末列表计数", () => {
    const source = sources.find((item) => item.id === "sports")!;
    const article = extractArticle(
      sportsArticle,
      "https://ytxy.sicau.edu.cn/info/1095/100.htm",
      source,
    );
    expect(article.attachments).toHaveLength(1);
    expect(article.publishedAt).toBe("2026-10-14");
  });
  it("建筑与城乡规划学院把「日」与「年-月」两块日期拼成完整日期", () => {
    const source = sources.find((item) => item.id === "architecture-planning")!;
    const page = extractList(architectureList, source.listUrl, source);
    expect(page.items[0].publishedAt).toBe("2026-10-31");
  });
  it("商旅学院单页栏目的「下页」是不可点文本时按末页结束", () => {
    const source = sources.find((item) => item.id === "business-tourism")!;
    expect(source.channels[0].selectors.pagination).not.toContain("p_pages");
    const page = extractList(businessTourismList, source.listUrl, source);
    expect(page.next).toBeNull();
    expect(page.items).toHaveLength(1);
  });
  it("食品学院允许静态同源 /__local PDF 并保留 download.jsp，拒绝跨域、任意路径与非 PDF", () => {
    const source = sources.find((item) => item.id === "food-science")!;
    expect(source.version).toBe("2");
    expect(source.channels[0].version).toBe("2");
    const page = (body: string, extraAttachments = "") =>
      `<div class="article"><h2 class="tit">食品质量与安全专业工程教育认证工作通知</h2><p class="conttime"><span>发布时间：2026-11-10</span></p><div class="cont" id="vsb_content"><div class="v_news_content">${body}</div>${extraAttachments}</div></div>`;
    const url = "https://spxy.sicau.edu.cn/info/1021/152891.htm";
    const article = extractArticle(
      page(
        '<p><script>showVsbpdfIframe("/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf","100%","600");</script></p>',
        '<ul><li>附件【<a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=2&wbfileid=42B76B57">附件1：工作指南.pdf</a>】</li></ul>',
      ),
      url,
      source,
    );
    expect(article).toMatchObject({
      title: "食品质量与安全专业工程教育认证工作通知",
      publishedAt: "2026-11-10",
      text: "",
      paragraphs: [],
      attachments: [
        {
          title: "附件1：工作指南.pdf",
          url: "https://spxy.sicau.edu.cn/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=2&wbfileid=42B76B57",
        },
        {
          title: "食品质量与安全专业工程教育认证工作通知",
          url: "https://spxy.sicau.edu.cn/__local/D/8C/D1/E082D7AD83D29BA3C6B1C18F797_51E5D4F7_178AD.pdf",
        },
      ],
    });
    for (const badScript of [
      'showVsbpdfIframe("https://other.test/__local/D/8C/D1/ABC.pdf","100%");',
      'showVsbpdfIframe("/private/ABC.pdf","100%");',
      'showVsbpdfIframe("/__local/ABC.pdf","100%");',
      'showVsbpdfIframe("/__local/D/8C/D1/ABC.jpg","100%");',
      'showVsbpdfIframe("/__local/D/8C/D1/ABC.pdf" + token,"100%");',
    ])
      expect(() =>
        extractArticle(
          page(`<p><script>${badScript}</script></p>`),
          url,
          source,
        ),
      ).toThrow("正文为空");
  });
  it("公共管理学院仅对严格纯图公管大讲堂海报跳过，保留空容器、普通纯图、竞赛线索、链接与他院报错", () => {
    const source = sources.find((item) => item.id === "public-administration")!;
    const otherSource = sources.find((item) => item.id === "law")!;
    const url = "https://fpa.sicau.edu.cn/info/1074/9440.htm";
    const posterImg =
      '<p><img class="img_vsb_content" src="/__local/D/7A/04/1DE077AB97CF96C02406F60B484_64140804_DB707.jpg"></p>';
    const article = (title: string, body: string, attachments = "") =>
      `<div id="newsconttitle"><h1>${title}</h1><p>2026-11-11</p></div><form name="_newscontent_fromname"><div id="vsb_content"><div class="v_news_content">${body}</div></div>${attachments}</form>`;

    let thrown: unknown;
    try {
      extractArticle(
        article("公管大讲堂：新时代的土地经济学", posterImg),
        url,
        source,
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "public-administration-academic-poster",
    });

    const normal = extractArticle(
      article(
        "公管大讲堂：新时代的土地经济学",
        `${posterImg}<p>讲座时间：2026年11月15日，地点：文法楼报告厅，欢迎全院师生参加。</p>`,
      ),
      url,
      source,
    );
    expect(normal.text).toContain("讲座时间：2026年11月15日");

    for (const [targetSource, title, body, attachments] of [
      [source, "公管大讲堂：新时代的土地经济学", "<p><br></p>", ""],
      [source, "关于学院近期教学安排的通知", posterImg, ""],
      [source, "公管大讲堂：挑战杯竞赛专题辅导", posterImg, ""],
      [
        source,
        "公管大讲堂：新时代的土地经济学",
        `${posterImg}<p><a href="https://fpa.sicau.edu.cn/info/1074/9400.htm">详情</a></p>`,
        "",
      ],
      [
        source,
        "公管大讲堂：新时代的土地经济学",
        posterImg,
        '<ul><li><a href="/system/_content/download.jsp?owner=1">附件：资料.pdf</a></li></ul>',
      ],
      [
        source,
        "公管大讲堂：新时代的土地经济学",
        '<p><img class="img_vsb_content" src="/__local/D/7A/04/1DE077AB97CF96C02406F60B484_64140804_DB707.jpg" alt="竞赛海报"></p>',
        "",
      ],
      [
        source,
        "公管大讲堂：新时代的土地经济学",
        `${posterImg}<script>showVsbpdfIframe("/private/bad.pdf","100%");</script>`,
        "",
      ],
      [otherSource, "公管大讲堂：新时代的土地经济学", posterImg, ""],
    ] as const) {
      let negativeError: unknown;
      try {
        extractArticle(
          targetSource.id === "law"
            ? `<form name="_newscontent_fromname"><h3>${title}</h3><p class="abstitle">2026-11-11</p><div id="vsb_content"><div class="v_news_content">${body}</div></div></form>`
            : article(title, body, attachments),
          url,
          targetSource,
        );
      } catch (error) {
        negativeError = error;
      }
      expect(negativeError).toMatchObject({ code: "empty-article" });
    }
  });
  it("单页核验仅允许明确声明 single-page 的两院栏目，且验证分页控件、真实列表样本与日期范围", () => {
    const horticulture = sources.find((item) => item.id === "horticulture")!;
    const businessTourism = sources.find(
      (item) => item.id === "business-tourism",
    )!;
    const landscape = sources.find(
      (item) => item.id === "landscape-architecture",
    )!;
    const animalScience = sources.find((item) => item.id === "animal-science")!;

    expect(horticulture.channels[0].pagination).toEqual({
      mode: "single-page",
    });
    expect(businessTourism.channels[0].pagination).toEqual({
      mode: "single-page",
    });
    expect(animalScience.channels[0].pagination).toBeUndefined();

    const horticultureSingleHtml = `<ul>${[
      ["2026-12", "05", "22693", "2027年寒假社会实践通知"],
      ["2026-12", "03", "22643", "年度考核通知"],
      ["2026-10", "21", "9372", "第十四届大学生职业规划大赛校内选拔赛通知"],
      ["2026-09", "09", "19493", "开题报告与专业实践通知"],
    ]
      .map(
        ([ym, day, id, title], index) =>
          `<li id="line_u10_${index}"><div class="date"><p class="str">${ym}</p><p>${day}</p></div><div class="xwdd"><h1><a href="../info/1058/${id}.htm">${title}</a></h1></div></li>`,
      )
      .join(
        "",
      )}</ul><div class="pb_sys_common"><span class="p_pages"><span class="p_first_d p_fun_d">首页</span><span class="p_prev_d p_fun_d">上页</span><span class="p_no_d">1</span><span class="p_next_d p_fun_d">下页</span><span class="p_last_d p_fun_d">尾页</span></span></div>`;
    expect(
      inspectSinglePage(
        horticultureSingleHtml,
        horticulture.listUrl,
        horticulture,
        ["https://yyx.sicau.edu.cn/info/1058/9372.htm"],
      ),
    ).toMatchObject({
      itemCount: 4,
      minDate: "2026-09-09",
      maxDate: "2026-12-05",
      missingDateCount: 0,
      paginationControl: "首页上页1下页尾页",
    });

    const businessSingleHtml = `<ul>${[
      ["2025-04-20", "12993", "致全体校友的一封信"],
      ["2026-11-20", "20157", "教师教学竞赛评选结果"],
      ["2026-11-11", "20017", "第十七届全国大学生电子商务挑战赛校级选拔赛通知"],
      ["2026-09-22", "18337", "研究生奖助项目评选通知"],
    ]
      .map(
        ([date, id, title], index) =>
          `<li id="line_u7_${index}"><span>${date}</span><a href="../info/1053/${id}.htm" title="${title}">${title}</a></li>`,
      )
      .join(
        "",
      )}</ul><table><tr><td nowrap align="left"><div><span class="PrevDisabled">首页</span><span class="PrevDisabled">上页</span><span class="NextDisabled">下页</span><span class="NextDisabled">尾页</span></div></td></tr></table>`;
    expect(
      inspectSinglePage(
        businessSingleHtml,
        businessTourism.listUrl,
        businessTourism,
        ["https://slxy.sicau.edu.cn/info/1053/20017.htm"],
      ),
    ).toMatchObject({
      itemCount: 4,
      minDate: "2025-04-20",
      maxDate: "2026-11-20",
      missingDateCount: 0,
      paginationControl: "首页上页下页尾页",
    });

    // 历史两页、仅有 next=null 的多页末页、空分页容器、样本不在列表、未声明单页的栏目均拒绝
    expect(() =>
      inspectSinglePage(horticultureList, horticulture.listUrl, horticulture, [
        "https://yyx.sicau.edu.cn/info/1058/100.htm",
      ]),
    ).toThrow();
    expect(() =>
      inspectSinglePage(
        horticultureSingleHtml.replace(
          '<span class="p_first_d p_fun_d">首页</span>',
          '<a href="xytz.htm">首页</a>',
        ),
        horticulture.listUrl,
        horticulture,
        ["https://yyx.sicau.edu.cn/info/1058/9372.htm"],
      ),
    ).toThrow();
    expect(() =>
      inspectSinglePage(
        horticultureSingleHtml.replace(
          /<span class="p_pages">[\s\S]*<\/span><\/div>/,
          '<span class="p_pages"></span></div>',
        ),
        horticulture.listUrl,
        horticulture,
        ["https://yyx.sicau.edu.cn/info/1058/9372.htm"],
      ),
    ).toThrow();
    expect(() =>
      inspectSinglePage(
        horticultureSingleHtml,
        horticulture.listUrl,
        horticulture,
        ["https://yyx.sicau.edu.cn/info/1058/99999.htm"],
      ),
    ).toThrow();
    expect(() =>
      inspectSinglePage(landscapeList, landscape.listUrl, landscape, [
        "https://fjylxy.sicau.edu.cn/info/1046/55091.htm",
      ]),
    ).toThrow();
    expect(() =>
      inspectSinglePage(
        animalScienceList,
        animalScience.listUrl,
        animalScience,
        ["https://dkxy.sicau.edu.cn/info/1032/100.htm"],
      ),
    ).toThrow();
  });
  it("首期仅经济学院开启静态内嵌PDF自动提取，同规范URL锚点与内嵌合并保留全部标题和embedded标记", () => {
    const economics = sources.find((s) => s.id === "economics")!;
    expect(economics.embeddedStaticPdfAutoFetch).toBe(true);
    for (const otherId of [
      "food-science",
      "information-engineering",
      "sports",
    ]) {
      const other = sources.find((s) => s.id === otherId)!;
      expect(other.embeddedStaticPdfAutoFetch).not.toBe(true);
    }
    const article = extractArticle(
      `<form name="_newscontent_fromname"><div><h1>辩论赛通知</h1><p>2026-09-08</p></div><div id="vsb_content"><div class="v_news_content"><script>showVsbpdfIframe("/__local/A/BB/CC/rules.pdf","800","1000");</script></div></div><ul><li><a href="/__local/A/BB/CC/rules.pdf?utm_source=anchor">参赛名单.pdf</a></li><li><a href="/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=9">附件2.pdf</a></li></ul></form>`,
      "https://jjxy.sicau.edu.cn/info/1074/25512.htm",
      economics,
    );
    expect(article.attachments).toEqual([
      {
        title: "参赛名单.pdf\n辩论赛通知",
        url: "https://jjxy.sicau.edu.cn/__local/A/BB/CC/rules.pdf",
        embedded: true,
      },
      {
        title: "附件2.pdf",
        url: "https://jjxy.sicau.edu.cn/system/_content/download.jsp?urltype=news.DownloadAttachUrl&owner=1&wbfileid=9",
      },
    ]);
  });
});
