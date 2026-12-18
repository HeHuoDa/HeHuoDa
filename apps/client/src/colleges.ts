import {
  colleges as domainColleges,
  type CollegeId,
} from "@hehuoda/client-domain/colleges";

const emblemModules = import.meta.glob<string>("./assets/colleges/*.png", {
  eager: true,
  import: "default",
});

const whiteArtworkIds = new Set<CollegeId>([
  "horticulture",
  "food-science",
  "mechanical-electrical",
  "architecture-planning",
]);

export const collegeShortNames: Record<CollegeId, string> = {
  agriculture: "农学院",
  "animal-science": "动科学院",
  "veterinary-medicine": "动医学院",
  "grassland-science": "草业学院",
  fisheries: "水产学院",
  forestry: "林学院",
  horticulture: "园艺学院",
  "landscape-architecture": "风景园林",
  resources: "资源学院",
  environment: "环境学院",
  economics: "经济学院",
  management: "管理学院",
  "agricultural-engineering": "农工学院",
  "food-science": "食品学院",
  science: "理学院",
  "life-science": "生科学院",
  "mechanical-electrical": "机电学院",
  "information-engineering": "信工学院",
  "water-conservancy": "水利水电",
  humanities: "人文学院",
  "public-administration": "公管学院",
  law: "法学院",
  sports: "体育学院",
  "arts-media": "艺传学院",
  "architecture-planning": "建城学院",
  "civil-engineering": "土木学院",
  "business-tourism": "商旅学院",
};

export interface CollegeItem {
  id: CollegeId;
  name: string;
  shortName: string;
  emblem: string | null;
  whiteArtwork: boolean;
}

export const collegeItems: readonly CollegeItem[] = domainColleges.map((c) => ({
  id: c.id,
  name: c.name,
  shortName: collegeShortNames[c.id],
  emblem: emblemModules[`./assets/colleges/${c.id}.png`] ?? null,
  whiteArtwork: whiteArtworkIds.has(c.id),
}));
