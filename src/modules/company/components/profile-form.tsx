"use client";

import * as React from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { IMAGE_MIMES } from "@/lib/file-types";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { removeCompanyLogoAction, saveCompanyProfileAction, uploadCompanyLogoAction } from "../actions";
import type { CompanyProfileView } from "../queries";
import { FileUpload } from "./company-parts";

const TEXT_FIELDS = [
  { name: "nameEn", label: "영문 회사명", max: 100 },
  { name: "ceoName", label: "대표자", max: 50 },
  { name: "bizRegNo", label: "사업자등록번호", max: 30 },
  { name: "businessType", label: "업종·주요 사업", max: 100 },
  { name: "phone", label: "전화", max: 30, type: "tel" },
  { name: "fax", label: "팩스", max: 30, type: "tel" },
  { name: "email", label: "이메일", max: 100, type: "email" },
  { name: "website", label: "홈페이지", max: 200 },
] as const;

function ReadOnly({ profile }: { profile: CompanyProfileView }) {
  const rows: [string, string | null][] = [
    ["회사명", profile.companyName],
    ["영문 회사명", profile.nameEn],
    ["대표자", profile.ceoName],
    ["사업자등록번호", profile.bizRegNo],
    ["설립일", profile.foundedOn],
    ["업종·주요 사업", profile.businessType],
    ["주소", profile.address],
    ["전화", profile.phone],
    ["팩스", profile.fax],
    ["이메일", profile.email],
    ["홈페이지", profile.website],
    ["사업 소개", profile.businessSummary],
    ["비전", profile.vision],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]" data-testid="company-profile-view">
      {rows.map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className="text-sm font-medium text-muted">{label}</dt>
          <dd className="min-w-0 text-sm break-words whitespace-pre-wrap text-ink">{value && value.trim() !== "" ? value : "—"}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** 기본현황·사업소개. 수정 권한이 없으면 읽기 전용으로 보여 준다. */
export function ProfileForm({ profile, canEdit }: { profile: CompanyProfileView; canEdit: boolean }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader title="기본현황·사업소개" description="회사소개서의 회사 개요·사업 소개·비전에 그대로 나옵니다. 빈 항목은 소개서에서 빠집니다." />
        <CardBody>
          {canEdit ? (
            <ActionForm action={saveCompanyProfileAction}>
              {(errors) => (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="회사명" htmlFor="profile-companyName" required error={errors?.companyName}>
                      <Input id="profile-companyName" name="companyName" defaultValue={profile.companyName} maxLength={100} />
                    </Field>
                    {TEXT_FIELDS.slice(0, 3).map((f) => (
                      <Field key={f.name} label={f.label} htmlFor={`profile-${f.name}`} error={errors?.[f.name]}>
                        <Input id={`profile-${f.name}`} name={f.name} defaultValue={profile[f.name] ?? ""} maxLength={f.max} />
                      </Field>
                    ))}
                    <Field label="설립일" htmlFor="profile-foundedOn" error={errors?.foundedOn}>
                      <Input id="profile-foundedOn" name="foundedOn" type="date" defaultValue={profile.foundedOn ?? ""} />
                    </Field>
                    {TEXT_FIELDS.slice(3).map((f) => (
                      <Field key={f.name} label={f.label} htmlFor={`profile-${f.name}`} error={errors?.[f.name]}>
                        <Input id={`profile-${f.name}`} name={f.name} type={"type" in f ? f.type : "text"} defaultValue={profile[f.name] ?? ""} maxLength={f.max} />
                      </Field>
                    ))}
                  </div>
                  <Field label="주소" htmlFor="profile-address" error={errors?.address}>
                    <Input id="profile-address" name="address" defaultValue={profile.address ?? ""} maxLength={200} />
                  </Field>
                  <Field label="사업 소개" htmlFor="profile-businessSummary" hint="회사소개서 본문에 들어갑니다. 줄을 바꾸면 문단이 나뉩니다." error={errors?.businessSummary}>
                    <Textarea id="profile-businessSummary" name="businessSummary" rows={6} maxLength={3000} defaultValue={profile.businessSummary ?? ""} />
                  </Field>
                  <Field label="비전" htmlFor="profile-vision" error={errors?.vision}>
                    <Textarea id="profile-vision" name="vision" rows={3} maxLength={1000} defaultValue={profile.vision ?? ""} />
                  </Field>
                  <ActionSubmit className="self-start">저장</ActionSubmit>
                </>
              )}
            </ActionForm>
          ) : (
            <ReadOnly profile={profile} />
          )}
        </CardBody>
      </Card>
      <Card className="self-start">
        <CardHeader title="회사 로고" description="회사소개서 머리에 들어갑니다." />
        <CardBody>
          <FileUpload
            label="로고"
            accept={IMAGE_MIMES}
            current={profile.logo}
            uploadAction={uploadCompanyLogoAction}
            removeAction={removeCompanyLogoAction}
            canEdit={canEdit}
          />
        </CardBody>
      </Card>
    </div>
  );
}
