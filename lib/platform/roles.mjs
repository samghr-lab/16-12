/* One definition of who is who. A PERSON is stored as employee | technician | lead (lib/authority/persons.mjs); a SESSION acts as employee | l2_engineer | it_approver.
   "technician" and "l2_engineer" are the same human role seen from the two sides. This file maps names only: it grants nothing, every module still checks its own rules. */
export const ACTOR_OF = Object.freeze({ employee: "employee", technician: "l2_engineer", lead: "it_approver" });
export const ROLE_OF = Object.freeze(Object.fromEntries(Object.entries(ACTOR_OF).map(([role, actor]) => [actor, role])));
/* person roles that may hold a ticket: the assigner gives a lead only a P1 with no skilled person (sd-assign.mjs) */
export const ASSIGNABLE_ROLES = Object.freeze(["technician", "lead"]);
