# Security Specification & TDD Invariants

## 1. Data Invariants
1. Every document in `users`, `user_invites`, `classes`, `faculty`, `students`, `projects`, `project_teams`, `team_codes`, `progress_updates`, `reviews`, `milestone_submissions`, `student_milestones`, `presentations`, `generated_reports`, `import_logs`, `audit_logs`, and `settings` requires a verified Firebase Auth identity (`request.auth != null && request.auth.token.email_verified == true`).
2. Users cannot self-assign `Administrator`, `Dean`, `HOD`, or `Faculty` roles during signup; role elevation is strictly restricted to Administrators (or matched against an Administrator-created `user_invites` document).
3. Students can read and submit updates ONLY for their own `studentEmail == request.auth.token.email` records and cannot modify guide-verified scores (`verifiedPct`, `demoReady`), `guideDecision` in `milestone_submissions`, or approved project topic fields once `approvalStatus == 'Approved'`.
4. Once a project topic is approved (`approvalStatus == 'Approved'`), ONLY `HOD` and `Administrator` can modify the approved project topic (`projectTitle`, `domain`, `primaryDomain`, `projectType`, `problemStatement`, `objectives`) or re-approve/override `approvalStatus`. `Student` and `Faculty` have view-only access to approved topic fields.
5. `Dean` role has strictly read-only visibility across dashboards and monitoring collections and cannot create, update, or delete any records.
6. Project team membership enforces same `departmentId`, same `academicYear`, no duplicate concurrent active team membership (`activeTeamId`), and configurable `maxTeamSize` from `settings/portal_config` (default `3`, minimum `2`).
7. Faculty can access ONLY students, classes, projects, teams, milestone submissions, and progress updates where `facultyEmail == request.auth.token.email`.
8. `progress_updates`, `reviews`, `milestone_submissions`, and `generated_reports` preserve immutable history (no client deletes).
9. Every write validates strict allowed keys (`hasAll` / `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), field types, string `.size()` bounds, ID regex (`^[a-zA-Z0-9_-]+$`), and server timestamp equality (`request.time`).

## 2. Dirty Dozen Payloads (Must All Return PERMISSION_DENIED)
1. Unauthenticated read on `/students/STU-001` (`request.auth == null`).
2. Unverified email spoofing admin email (`email_verified == false`).
3. Student self-escalating `role: "Administrator"` or `"Dean"` in `/users/{uid}` create/update.
4. Student A reading Student B's `/students/{studentId}` or `/projects/{projectId}`.
5. Student A listing `/students` without `where('studentEmail', '==', auth.email)`.
6. Faculty A reading/modifying a student, project, or milestone submission assigned to Faculty B (`facultyEmail` mismatch).
7. Student or Faculty modifying `projectTitle` or `approvalStatus` after `approvalStatus == 'Approved'`.
8. Dean attempting any write operation on `/projects`, `/students`, `/settings`, or `/milestone_submissions`.
9. Student modifying `verifiedPct`, `guideDecision: "Approved"`, or injecting ghost fields.
10. Student joining a second active team while `activeTeamId` is already populated, or exceeding `settings/portal_config.maxTeamSize`.
11. Client deleting an immutable `/progress_updates/{updateId}`, `/reviews/{reviewId}`, or `/milestone_submissions/{submissionId}` record.
12. Non-admin user creating `/import_logs/{importId}` or `/user_invites/{inviteId}`.
