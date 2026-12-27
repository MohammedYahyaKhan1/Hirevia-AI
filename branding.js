export const BRAND = {
  name: "Hirevia AI",
  shortName: "Hirevia",
  projectTitle: "Intelligent Career & Placement Management Platform",
  browserTitle: "Hirevia AI | Intelligent Career & Placement Management",
  tagline: "Your Journey from Application to Offer.",
  packageName: "hirevia-ai",
  description:
    "An intelligent, AI-powered career management platform designed to help students and job seekers track job applications, manage campus placements, prepare for interviews, analyze career progress, and make informed career decisions.",
  logoPath: "/icon.svg",
  icon192Path: "/icon-192.png",
  icon512Path: "/icon-512.png",
  maskableIconPath: "/icon-maskable-512.png",
};

export function pageTitle(section) {
  if (!section) return BRAND.browserTitle;
  return `${section} | ${BRAND.name}`;
}
