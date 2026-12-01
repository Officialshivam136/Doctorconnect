import { Role } from "@prisma/client";

/**
 * Granular permissions. Role→permission mapping is deny-by-default.
 * Permissions ending in ":own"/":assigned"/":org" are *scoped*: holding one only means the
 * role may attempt the action; services must still verify the resource belongs to the actor
 * (ownership, assignment or organization membership). See policy checks in each module.
 */
export const PERMISSIONS = [
  "profile:read:own",
  "profile:update:own",
  "dependent:manage:own",
  "appointment:create:own",
  "payment:pay:own",
  "earnings:read:own",
  "appointment:read:own",
  "appointment:read:assigned",
  "appointment:manage:assigned",
  "appointment:manage:org",
  "medical_record:read:own",
  "medical_record:read:consented",
  "doctor:profile:manage:own",
  "org:manage",
  "org:staff:manage",
  "review:create:own",
  "provider:verify",
  "user:read:any",
  "user:manage:any",
  "payment:read:any",
  "payment:refund",
  "review:moderate",
  "complaint:create:own",
  "complaint:handle",
  "audit:read",
  "analytics:read:platform",
  "analytics:read:org",
  "settings:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const patient: Permission[] = [
  "profile:read:own", "profile:update:own", "dependent:manage:own", "appointment:create:own", "payment:pay:own",
  "appointment:read:own", "medical_record:read:own", "review:create:own", "complaint:create:own",
];
const doctor: Permission[] = [
  "profile:read:own", "profile:update:own", "doctor:profile:manage:own", "earnings:read:own", "appointment:read:assigned",
  "appointment:manage:assigned", "medical_record:read:consented", "complaint:create:own",
];
const orgAdmin: Permission[] = [
  "profile:read:own", "profile:update:own", "org:manage", "org:staff:manage",
  "appointment:manage:org", "analytics:read:org", "complaint:create:own",
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  PATIENT: new Set(patient),
  DOCTOR: new Set(doctor),
  CLINIC_ADMIN: new Set(orgAdmin),
  HOSPITAL_ADMIN: new Set(orgAdmin),
  // Receptionists run the front desk: appointments yes, medical records never.
  RECEPTIONIST: new Set<Permission>(["profile:read:own", "profile:update:own", "appointment:manage:org", "complaint:create:own"]),
  // Support agents can handle complaints and look users up, but have NO medical record access.
  SUPPORT_AGENT: new Set<Permission>(["profile:read:own", "profile:update:own", "complaint:handle", "user:read:any"]),
  PLATFORM_ADMIN: new Set<Permission>([
    "profile:read:own", "profile:update:own", "provider:verify", "user:read:any", "user:manage:any",
    "payment:read:any", "payment:refund", "review:moderate", "complaint:handle", "audit:read",
    "analytics:read:platform", "settings:manage",
  ]),
};

/** Roles that must complete MFA before privileged permissions apply. */
export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set<Role>([
  "PLATFORM_ADMIN", "SUPPORT_AGENT", "CLINIC_ADMIN", "HOSPITAL_ADMIN",
]);

/** Roles users may self-register as. Org admins self-register but their organization is inert until an admin verifies it. Platform/support roles are provisioned by an admin, never self-service. */
export const SELF_REGISTERABLE_ROLES = ["PATIENT", "DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN"] as const;

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
