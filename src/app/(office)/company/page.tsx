import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { getBrochureIncludeOrg } from "@/modules/company/brochure";
import { BrochurePartnerList } from "@/modules/company/components/brochure-partner-list";
import { BrochurePreview } from "@/modules/company/components/brochure-preview";
import { CertificationList } from "@/modules/company/components/certification-list";
import { ExhibitionList } from "@/modules/company/components/exhibition-list";
import { ExportList } from "@/modules/company/components/export-list";
import { HistoryList } from "@/modules/company/components/history-list";
import { IpList } from "@/modules/company/components/ip-list";
import { ProductList } from "@/modules/company/components/product-list";
import { ProfileForm } from "@/modules/company/components/profile-form";
import {
  CERT_EXPIRING_DAYS,
  getCompanyProfile,
  listBrochureItems,
  listBrochurePartners,
  listCertifications,
  listExhibitions,
  listExportFormOptions,
  listExportRecords,
  listHistory,
  listIntellectualProperties,
} from "@/modules/company/queries";

export const metadata: Metadata = { title: "회사정보" };

const TAB_KEYS = ["profile", "history", "certifications", "ip", "exhibitions", "exports", "products", "partners", "brochure"] as const;

const TABS: TabItem[] = [
  { key: "profile", label: "기본현황" },
  { key: "history", label: "연혁" },
  { key: "certifications", label: "인증" },
  { key: "ip", label: "특허·상표" },
  { key: "exhibitions", label: "전시회" },
  { key: "exports", label: "수출 실적" },
  { key: "products", label: "제품" },
  { key: "partners", label: "주요 거래처" },
  { key: "brochure", label: "회사소개서" },
];

export default async function CompanyPage({ searchParams }: PageProps<"/company">) {
  const user = await requireOfficeUser();
  if (!can(user, "company.view")) return <Forbidden />;

  const tab = pickTab((await searchParams).tab, TAB_KEYS, "profile");
  const canEdit = can(user, "company.edit");
  const canViewAmount = can(user, "view_amount");

  let content: React.ReactNode;
  if (tab === "profile") {
    content = <ProfileForm profile={await getCompanyProfile()} canEdit={canEdit} />;
  } else if (tab === "history") {
    content = <HistoryList rows={await listHistory()} canEdit={canEdit} />;
  } else if (tab === "certifications") {
    content = <CertificationList rows={await listCertifications(await today())} canEdit={canEdit} expiringDays={CERT_EXPIRING_DAYS} />;
  } else if (tab === "ip") {
    content = <IpList rows={await listIntellectualProperties()} canEdit={canEdit} />;
  } else if (tab === "exhibitions") {
    content = <ExhibitionList rows={await listExhibitions()} canEdit={canEdit} />;
  } else if (tab === "exports") {
    const [rows, options, todayStr] = await Promise.all([listExportRecords({ canViewAmount }), listExportFormOptions(), today()]);
    content = <ExportList rows={rows} options={options} canEdit={canEdit} canViewAmount={canViewAmount} defaultYear={Number(todayStr.slice(0, 4))} />;
  } else if (tab === "products") {
    content = <ProductList rows={await listBrochureItems()} canEdit={canEdit} canEditMaster={can(user, "master.edit")} />;
  } else if (tab === "partners") {
    content = <BrochurePartnerList rows={await listBrochurePartners()} />;
  } else {
    content = <BrochurePreview canViewAmount={canViewAmount} canEdit={canEdit} includeOrg={await getBrochureIncludeOrg()} />;
  }

  return (
    <>
      <PageHeader title="회사정보" description="기본현황·연혁·인증·특허·전시회·수출 실적과 회사소개서" />
      <LinkTabs tabs={TABS} current={tab} basePath="/company" />
      {content}
    </>
  );
}
