/**
 * The mails every OWNER gets about WHO CAN GET INTO the workspace (slice 144):
 * somebody was invited to a role that holds protected powers, and somebody
 * accepted an invitation and is in. Both are SECURITY NOTICES (`owner-notice.ts`):
 * a minute at an unlocked computer was enough to make a lasting owner, and
 * nobody was told. A LINK, never data (ARC-09): neither says who; the Members
 * page they open does, with the roles and who invited them.
 */
export const MEMBER_INVITED_MAIL = "member.invited_protected" as const;
export const MEMBER_JOINED_MAIL = "member.joined" as const;
export const MEMBER_MAIL_KEYS = [MEMBER_INVITED_MAIL, MEMBER_JOINED_MAIL] as const;
