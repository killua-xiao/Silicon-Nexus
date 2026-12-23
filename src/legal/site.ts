/** Public legal/operator facts. Update contact if the mailbox changes. */
export const SITE_LEGAL = {
  productName: 'Silicon Nexus',
  siteUrl: 'https://silinex.xyz',
  contactEmail: 'lumi@archive2050.xyz',
  /** Customer-service address. A person reviews mail; replies are not automatic. */
  supportEmail: 'x-lumi@mail.grokbot.com',
  /** Existing shared mailbox, kept alongside the customer-service address. */
  existingContactEmail: 'lumi@archive2050.xyz',
  supportSubject: 'Silicon Nexus support',
  githubUrl: 'https://github.com/killua-xiao/Silicon-Nexus',
  icp: '鲁ICP备2026026469号-1',
  icpUrl: 'https://beian.miit.gov.cn/',
} as const;

export function supportMailto(email: string = SITE_LEGAL.supportEmail): string {
  return `mailto:${email}?subject=${encodeURIComponent(SITE_LEGAL.supportSubject)}`;
}
