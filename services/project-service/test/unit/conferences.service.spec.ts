import {
  cleanSettings,
  ConferencesService,
} from '../../src/modules/conferences/conferences.service';
import type { ConferencesRepository } from '../../src/modules/conferences/conferences.repository';
import type { NotificationsService } from '../../src/modules/conferences/notifications.service';
import type { PapersRepository } from '../../src/modules/conferences/papers.repository';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';
import {
  ADVISOR,
  ADMIN,
  CLASSMATE,
  CONFERENCE_ID,
  errorCode,
  firstRecipients,
  GROUP_ID,
  groupRow,
  OTHER_GROUP_ID,
  OUTSIDER,
  STUDENT,
  world,
  type World,
} from './conference-fixtures';

function service(state: World): ConferencesService {
  return new ConferencesService(
    state.access,
    state.conferences as unknown as ConferencesRepository,
    state.papers as unknown as PapersRepository,
    state.notifications as unknown as NotificationsService,
    state.storage as unknown as AssetStorage,
  );
}

const SETTINGS = { name: ' RIVF 2026 ', templateId: 'ieee', templateName: 'IEEE' };

describe('ConferencesService', () => {
  describe('create', () => {
    it('is for Admin only', async () => {
      const state = world();
      expect(await errorCode(service(state).create(SETTINGS, STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      expect(await errorCode(service(state).create(SETTINGS, { ...STUDENT, role: 'admin' }))).toBe(
        'NO_ERROR',
      );
      expect(await errorCode(service(state).create(SETTINGS, ADVISOR))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
    });

    it('adds the students once each, never the advisor, and tells them', async () => {
      const state = world();
      await service(state).create(
        { ...SETTINGS, memberEmails: [' An@Example.com', 'an@example.com', 'LAN@uit.edu.vn', 'x'] },
        ADMIN,
      );

      const [settings, advisor, , members] = state.conferences.create.mock.calls[0] as Parameters<
        ConferencesRepository['create']
      >;
      expect(settings.name).toBe('RIVF 2026');
      expect(advisor).toEqual({ id: ADVISOR.id, name: ADVISOR.name, email: ADVISOR.email });
      expect(members).toEqual(['an@example.com']);
      expect(firstRecipients(state)).toEqual(['an@example.com']);
    });
  });

  describe('cleanSettings', () => {
    it('rejects an empty name, an impossible deadline and a page limit below one', () => {
      expect(() => cleanSettings({ name: '  ' })).toThrow('conference name');
      expect(() => cleanSettings({ name: 'A', deadline: '2026-02-30' })).toThrow('deadline is invalid');
      expect(() => cleanSettings({ name: 'A', maxPages: -2 })).toThrow('page limit');
    });

    it('treats an empty deadline and a zero page limit as none', () => {
      expect(cleanSettings({ name: 'A', deadline: '', maxPages: 0 })).toMatchObject({
        deadline: null,
        maxPages: null,
        templateId: 'article',
      });
      expect(cleanSettings({ name: 'A', deadline: '2026-12-31', maxPages: '8.7' })).toMatchObject({
        deadline: '2026-12-31',
        maxPages: 8,
      });
    });
  });

  describe('get', () => {
    it('shows a student their own group only, without join codes', async () => {
      const state = world({
        groups: [
          groupRow(),
          groupRow({ id: OTHER_GROUP_ID, name: 'Nhóm 2', memberEmails: [CLASSMATE.email] }),
        ],
      });

      const detail = await service(state).get(CONFERENCE_ID, STUDENT);

      expect(detail.currentUserRole).toBe('student');
      expect(detail.conference.inviteCode).toBeNull();
      expect(detail.groups.map((group) => [group.id, group.inviteCode])).toEqual([
        [GROUP_ID, null],
      ]);
      expect(state.papers.listPapers).toHaveBeenCalledWith(CONFERENCE_ID, GROUP_ID);
    });

    it('shows Admin every group with join codes and hides codes from reviewers', async () => {
      const state = world({
        groups: [groupRow({ id: OTHER_GROUP_ID, name: 'Nhóm 2' }), groupRow()],
      });

      const detail = await service(state).get(CONFERENCE_ID, ADMIN);

      expect(detail.conference.inviteCode).toBe('conferenceCode');
      expect(detail.groups.map((group) => group.name)).toEqual(['Nhóm 1', 'Nhóm 2']);
      expect(detail.groups[0].inviteCode).toBe('groupCode123');
      const reviewer = await service(state).get(CONFERENCE_ID, ADVISOR);
      expect(reviewer.groups).toHaveLength(2);
      expect(reviewer.conference.inviteCode).toBeNull();
      expect(reviewer.groups[0].inviteCode).toBeNull();
    });

    it('takes advising away from a creator who may no longer run conferences', async () => {
      const formerAdvisor = { ...ADVISOR, academicRole: 'student' };
      const state = world();

      expect(await errorCode(service(state).get(CONFERENCE_ID, formerAdvisor))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      expect(await errorCode(service(state).delete(CONFERENCE_ID, formerAdvisor))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      // Still listed as a student only if they are a member; the query matches no advisor id.
      await service(state).list(formerAdvisor);
      expect(state.conferences.listForUser).toHaveBeenCalledWith(null, ADVISOR.email, false);
    });

    it('lets Admin manage without granting reviewer powers', async () => {
      const state = world();
      const admin = { ...ADVISOR, role: 'admin', academicRole: undefined };

      expect((await service(state).get(CONFERENCE_ID, admin)).currentUserRole).toBe('admin');
      await service(state).list(admin);
      expect(state.conferences.listForUser).toHaveBeenCalledWith(null, ADVISOR.email, true);
    });

    it('answers 404 for an unknown conference and 403 to someone outside it', async () => {
      const state = world();
      expect(await errorCode(service(state).get('not-a-uuid', ADVISOR))).toBe(
        'CONFERENCE_NOT_FOUND',
      );
      expect(await errorCode(service(state).get(CONFERENCE_ID, OUTSIDER))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
    });
  });

  describe('join', () => {
    it('puts a newcomer in the conference and in the group whose link they opened', async () => {
      const state = world();

      expect(await service(state).join('groupCode123', OUTSIDER)).toEqual({
        conferenceId: CONFERENCE_ID,
      });
      expect(state.conferences.addMembers).toHaveBeenCalledWith(CONFERENCE_ID, [OUTSIDER.email]);
      expect(state.conferences.addGroupMembers).toHaveBeenCalledWith(GROUP_ID, CONFERENCE_ID, [
        OUTSIDER.email,
      ]);
    });

    it('refuses a group link to someone already in another group', async () => {
      const state = world({
        groups: [
          groupRow(),
          groupRow({ id: OTHER_GROUP_ID, inviteCode: 'otherCode123', memberEmails: [] }),
        ],
      });
      expect(await errorCode(service(state).join('otherCode123', STUDENT))).toBe(
        'ALREADY_IN_GROUP',
      );
      expect(await errorCode(service(state).join('unknownCode', STUDENT))).toBe('INVITE_NOT_FOUND');
    });
  });

  describe('groups', () => {
    it('lets Admin add a newcomer and rejects student management', async () => {
      const state = world();

      expect(
        await errorCode(
          service(state).addGroupMembers(CONFERENCE_ID, GROUP_ID, ['New@Example.com'], STUDENT),
        ),
      ).toBe('CONFERENCE_FORBIDDEN');
      await service(state).addGroupMembers(CONFERENCE_ID, GROUP_ID, ['New@Example.com'], ADMIN);

      expect(state.conferences.addGroupMembers).toHaveBeenCalledWith(GROUP_ID, CONFERENCE_ID, [
        'new@example.com',
      ]);
      expect(firstRecipients(state)).toEqual(['new@example.com']);
    });

    it('refuses the advisor and people who already have a group', async () => {
      const state = world({
        groups: [
          groupRow(),
          groupRow({ id: OTHER_GROUP_ID, name: 'Nhóm 2', memberEmails: [CLASSMATE.email] }),
        ],
      });
      const groups = service(state);

      expect(
        await errorCode(groups.addGroupMembers(CONFERENCE_ID, GROUP_ID, [ADVISOR.email], ADMIN)),
      ).toBe('VALIDATION_FAILED');
      expect(
        await errorCode(groups.addGroupMembers(CONFERENCE_ID, GROUP_ID, [CLASSMATE.email], ADMIN)),
      ).toBe('ALREADY_IN_GROUP');
      expect(state.conferences.addGroupMembers).not.toHaveBeenCalled();
    });

    it('lets a student leave but not remove someone else', async () => {
      const state = world({
        groups: [groupRow({ memberEmails: [STUDENT.email, CLASSMATE.email] })],
      });
      const groups = service(state);

      expect(
        await errorCode(
          groups.removeGroupMember(CONFERENCE_ID, GROUP_ID, CLASSMATE.email, STUDENT),
        ),
      ).toBe('CONFERENCE_FORBIDDEN');
      expect(
        await errorCode(
          groups.removeGroupMember(CONFERENCE_ID, GROUP_ID, 'AN@example.com', STUDENT),
        ),
      ).toBe('NO_ERROR');
      expect(state.conferences.removeGroupMember).toHaveBeenCalledWith(GROUP_ID, STUDENT.email);
    });

    it('keeps a group that still has papers, and only the advisor deletes one', async () => {
      const state = world();
      const groups = service(state);

      expect(await errorCode(groups.deleteGroup(CONFERENCE_ID, GROUP_ID, STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      state.conferences.paperCountInGroup.mockResolvedValue(2);
      expect(await errorCode(groups.deleteGroup(CONFERENCE_ID, GROUP_ID, ADMIN))).toBe(
        'GROUP_HAS_PAPERS',
      );
      expect(state.conferences.deleteGroup).not.toHaveBeenCalled();
    });

    it('does not let a student who has a group create another', async () => {
      const state = world();
      expect(await errorCode(service(state).createGroup(CONFERENCE_ID, 'Nhóm mới', STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );

      state.conferences.groupNameTaken.mockResolvedValue(true);
      expect(await errorCode(service(state).createGroup(CONFERENCE_ID, 'nhóm 1', ADMIN))).toBe(
        'GROUP_NAME_TAKEN',
      );
    });
  });
});
