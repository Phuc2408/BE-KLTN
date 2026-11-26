import type { ConferencesRepository } from '../../src/modules/conferences/conferences.repository';
import type { NotificationsService } from '../../src/modules/conferences/notifications.service';
import type { PapersRepository } from '../../src/modules/conferences/papers.repository';
import {
  isPastDeadline,
  PapersService,
  type UploadedFile,
} from '../../src/modules/conferences/papers.service';
import type { AssetStorage } from '../../src/modules/projects/asset-storage';
import type { ProjectsService } from '../../src/modules/projects/projects.service';
import { ApiException } from '../../src/shared/http';
import {
  ADVISOR,
  ADMIN,
  CLASSMATE,
  CONFERENCE_ID,
  conferenceRow,
  errorCode,
  firstRecipients,
  firstStoredId,
  PAPER_ID,
  paperDto,
  paperRow,
  PROJECT_ID,
  STUDENT,
  VERSION_ID,
  world,
  type World,
} from './conference-fixtures';

function setup(
  state: World,
  projectRole: 'owner' | 'editor' | 'viewer' | null = 'owner',
): PapersService {
  const projects = {
    requireRole: jest.fn((_projectId: string, _userId: string, roles: string[]) =>
      projectRole && roles.includes(projectRole)
        ? Promise.resolve({ role: projectRole })
        : Promise.reject(new ApiException('PROJECT_FORBIDDEN', 'forbidden', 403)),
    ),
  };
  return new PapersService(
    state.access,
    state.conferences as unknown as ConferencesRepository,
    state.papers as unknown as PapersRepository,
    projects as unknown as ProjectsService,
    state.notifications as unknown as NotificationsService,
    state.storage as unknown as AssetStorage,
  );
}

/** A PDF with `pages` page objects written in the open. */
function pdf(pages: number): UploadedFile {
  const body = Array.from({ length: pages }, () => '<< /Type /Page >>').join('\n');
  const buffer = Buffer.from(`%PDF-1.4\n${body}\n%%EOF\n`, 'latin1');
  return { originalname: 'bai.pdf', mimetype: 'application/pdf', size: buffer.length, buffer };
}

describe('PapersService', () => {
  describe('create', () => {
    it('rejects a second paper for the whole group before creating or notifying', async () => {
      const state = world();
      state.conferences.paperCountInGroup.mockResolvedValue(1);
      expect(
        await errorCode(
          setup(state).create(CONFERENCE_ID, { projectId: PROJECT_ID, title: 'Second' }, STUDENT),
        ),
      ).toBe('GROUP_ALREADY_HAS_PAPER');
      expect(state.papers.create).not.toHaveBeenCalled();
      expect(state.notifications.notify).not.toHaveBeenCalled();
    });

    it.each([
      { code: '23505', constraint: 'uq_papers_group' },
      { driverError: { code: '23505', constraint: 'uq_papers_group' } },
    ])('maps a concurrent group uniqueness failure to a group conflict', async (databaseError) => {
      const state = world();
      state.papers.create.mockRejectedValue(databaseError);
      expect(
        await errorCode(
          setup(state).create(CONFERENCE_ID, { projectId: PROJECT_ID, title: 'Race' }, STUDENT),
        ),
      ).toBe('GROUP_ALREADY_HAS_PAPER');
      expect(state.notifications.notify).not.toHaveBeenCalled();
    });
    it('attaches a project the student can edit to their group', async () => {
      const state = world();

      await setup(state, 'editor').create(
        CONFERENCE_ID,
        { projectId: PROJECT_ID, title: '  ' },
        STUDENT,
      );

      expect(state.papers.create).toHaveBeenCalledWith(
        {
          conferenceId: CONFERENCE_ID,
          groupId: 'c0000000-0000-4000-8000-000000000002',
          projectId: PROJECT_ID,
          title: 'Untitled paper',
        },
        { id: STUDENT.id, name: STUDENT.name, email: STUDENT.email },
      );
    });

    it('refuses the advisor, a student with no group, a project they cannot edit, and a project already used', async () => {
      const input = { projectId: PROJECT_ID, title: 'Bài' };
      expect(await errorCode(setup(world()).create(CONFERENCE_ID, input, ADVISOR))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      expect(
        await errorCode(setup(world({ groups: [] })).create(CONFERENCE_ID, input, STUDENT)),
      ).toBe('NO_GROUP');
      expect(await errorCode(setup(world(), 'viewer').create(CONFERENCE_ID, input, STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );

      const used = world();
      used.papers.isProjectAttached.mockResolvedValue(true);
      expect(await errorCode(setup(used).create(CONFERENCE_ID, input, STUDENT))).toBe(
        'PROJECT_ALREADY_PAPER',
      );
    });
  });

  describe('access', () => {
    it('hides a paper from students of other groups', async () => {
      expect(await errorCode(setup(world()).get(PAPER_ID, CLASSMATE))).toBe('CONFERENCE_FORBIDDEN');
      expect(await errorCode(setup(world()).get(PAPER_ID, ADVISOR))).toBe('NO_ERROR');
    });

    it('answers nulls for a project whose paper the caller cannot see', async () => {
      expect(await setup(world()).byProject(PROJECT_ID, CLASSMATE)).toEqual({
        conference: null,
        paper: null,
        currentUserRole: null,
      });
    });
  });

  describe('submitVersion', () => {
    it('stores the PDF, numbers the version and tells the advisor', async () => {
      const state = world();

      await setup(state).submitVersion(PAPER_ID, pdf(2), { note: ' v1 ' }, STUDENT);

      const versionId = firstStoredId(state);
      expect(state.papers.addVersion).toHaveBeenCalledWith(
        PAPER_ID,
        {
          id: versionId,
          fileName: 'bai.pdf',
          size: expect.any(Number) as unknown,
          pageCount: 2,
          note: 'v1',
        },
        expect.objectContaining({ id: STUDENT.id }),
      );
      expect(firstRecipients(state)).toEqual([ADVISOR.email]);
    });

    it('counts the pages itself rather than trusting the browser', async () => {
      const state = world({ conference: conferenceRow({ maxPages: 4 }) });

      expect(
        await errorCode(setup(state).submitVersion(PAPER_ID, pdf(6), { pageCount: '3' }, STUDENT)),
      ).toBe('PAGE_LIMIT_EXCEEDED');
      expect(state.storage.put).not.toHaveBeenCalled();
    });

    it('refuses after the deadline, a file that is not a PDF, and the advisor', async () => {
      const late = world({ conference: conferenceRow({ deadline: '2020-01-01' }) });
      expect(await errorCode(setup(late).submitVersion(PAPER_ID, pdf(1), {}, STUDENT))).toBe(
        'DEADLINE_PASSED',
      );

      const html = { ...pdf(1), buffer: Buffer.from('<html>') };
      expect(await errorCode(setup(world()).submitVersion(PAPER_ID, html, {}, STUDENT))).toBe(
        'INVALID_PDF',
      );
      expect(await errorCode(setup(world()).submitVersion(PAPER_ID, pdf(1), {}, ADVISOR))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
    });

    it('removes the stored PDF when the version cannot be saved', async () => {
      const state = world();
      state.papers.addVersion.mockRejectedValue(new Error('db down'));

      await expect(setup(state).submitVersion(PAPER_ID, pdf(1), {}, STUDENT)).rejects.toThrow(
        'db down',
      );
      expect(state.storage.remove).toHaveBeenCalledWith([firstStoredId(state)]);
    });
  });

  describe('review', () => {
    const submitted = paperRow({ status: 'submitted' });
    const withVersion = (state: World): void => {
      state.papers.toDtos.mockResolvedValue([
        paperDto(submitted, {
          versions: [
            {
              id: VERSION_ID,
              number: 1,
              fileName: 'v1.pdf',
              size: 1,
              pageCount: 1,
              note: '',
              submittedAt: '',
              submittedBy: { id: STUDENT.id, name: STUDENT.name, email: STUDENT.email },
            },
          ],
        }),
      ]);
    };

    it('approves the latest version', async () => {
      const state = world({ paper: submitted });
      withVersion(state);

      await setup(state).review(PAPER_ID, 'approved', '', ADVISOR, VERSION_ID);

      expect(state.papers.recordReview).toHaveBeenCalledWith(
        PAPER_ID,
        VERSION_ID,
        'approved',
        '',
        expect.objectContaining({ id: ADVISOR.id }),
      );
    });

    it('is for the advisor, on a submitted paper only', async () => {
      const state = world({ paper: submitted });
      withVersion(state);
      expect(
        await errorCode(setup(state).review(PAPER_ID, 'approved', '', STUDENT, VERSION_ID)),
      ).toBe('CONFERENCE_FORBIDDEN');
      expect(
        await errorCode(setup(world()).review(PAPER_ID, 'approved', '', ADVISOR, VERSION_ID)),
      ).toBe('PAPER_VERSION_STALE');
    });

    it('passes the explicit PDF to the transactional submission check', async () => {
      expect(await errorCode(setup(world()).complete(PAPER_ID, ADVISOR, VERSION_ID))).toBe(
        'VERSION_NOT_FOUND',
      );
      const approved = world({
        paper: paperRow({ status: 'approved', approvedVersionId: VERSION_ID }),
      });
      withVersion(approved);
      expect(await errorCode(setup(approved).complete(PAPER_ID, ADVISOR, VERSION_ID))).toBe(
        'NO_ERROR',
      );
      expect(approved.papers.confirmExternalSubmission).toHaveBeenCalledWith(
        PAPER_ID,
        VERSION_ID,
        expect.objectContaining({ id: ADVISOR.id }),
      );
    });
  });

  describe('remove', () => {
    it('keeps an approved paper from its group and reviewer but lets Admin remove it with its files', async () => {
      const approved = (): World => world({ paper: paperRow({ status: 'approved' }) });
      expect(await errorCode(setup(approved()).remove(PAPER_ID, STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );

      const state = approved();
      expect(await errorCode(setup(state).remove(PAPER_ID, ADVISOR))).toBe('CONFERENCE_FORBIDDEN');
      await setup(state).remove(PAPER_ID, ADMIN);
      expect(state.storage.remove).toHaveBeenCalledWith(['file-1']);
    });
  });

  describe('comments', () => {
    it('stores whole-paper feedback without an anchor or changing the review decision', async () => {
      const state = world();
      const general = {
        id: VERSION_ID,
        versionId: VERSION_ID,
        page: null,
        x: null,
        y: null,
        text: 'Fix the layout',
        attachments: [],
        author: { id: ADVISOR.id, name: ADVISOR.name, email: ADVISOR.email },
        authorRole: 'advisor' as const,
        createdAt: '',
        resolved: false,
        parentId: null,
        selection: null,
      };
      state.papers.addComment.mockResolvedValue(general.id);
      state.papers.toDtos.mockResolvedValue([paperDto(paperRow(), { comments: [general] })]);
      expect(
        await setup(state).addComment(
          PAPER_ID,
          { versionId: VERSION_ID, scope: 'paper', text: general.text },
          [],
          ADVISOR,
        ),
      ).toEqual(general);
      expect(state.papers.addComment).toHaveBeenCalledWith(
        PAPER_ID,
        expect.objectContaining({ page: null, x: null, y: null, selection: null }),
        expect.anything(),
        'advisor',
      );
      expect(state.papers.changeStatus).not.toHaveBeenCalled();
      expect(state.papers.recordReview).not.toHaveBeenCalled();
    });

    it('inherits a whole-paper parent for a student reply, ignoring supplied pin coordinates', async () => {
      const state = world();
      state.papers.findComment.mockResolvedValue({
        id: PAPER_ID,
        versionId: VERSION_ID,
        authorId: ADVISOR.id,
        attachmentIds: [],
        page: null,
        x: null,
        y: null,
      });
      state.papers.addComment.mockResolvedValue(VERSION_ID);
      const reply = {
        id: VERSION_ID,
        versionId: VERSION_ID,
        page: null,
        x: null,
        y: null,
        text: 'I will fix it',
        attachments: [],
        author: { id: STUDENT.id, name: STUDENT.name, email: STUDENT.email },
        authorRole: 'student' as const,
        createdAt: '',
        resolved: false,
        parentId: PAPER_ID,
        selection: null,
      };
      state.papers.toDtos.mockResolvedValue([paperDto(paperRow(), { comments: [reply] })]);
      await setup(state).addComment(
        PAPER_ID,
        { versionId: VERSION_ID, parentId: PAPER_ID, page: 1, x: 0.9, y: 0.9, text: reply.text },
        [],
        STUDENT,
      );
      expect(state.papers.addComment).toHaveBeenCalledWith(
        PAPER_ID,
        expect.objectContaining({ parentId: PAPER_ID, page: null, x: null, y: null }),
        expect.anything(),
        'student',
      );
    });

    it('rejects new whole-paper feedback from a student before storing or notifying', async () => {
      const state = world();
      expect(
        await errorCode(
          setup(state).addComment(
            PAPER_ID,
            { versionId: VERSION_ID, scope: 'paper', text: 'New thread' },
            [],
            STUDENT,
          ),
        ),
      ).toBe('CONFERENCE_FORBIDDEN');
      expect(state.papers.addComment).not.toHaveBeenCalled();
      expect(state.notifications.notify).not.toHaveBeenCalled();
    });
    it.each([
      ['student author', STUDENT],
      ['student in another group', CLASSMATE],
      ['administrator without a reviewer assignment', ADMIN],
      ['unassigned lecturer', { ...ADVISOR, id: CLASSMATE.id, email: CLASSMATE.email }],
    ])(
      'rejects new PDF comments from a %s before storing attachments or notifying',
      async (_label, user) => {
        const state = world();
        const image: UploadedFile = {
          originalname: 'note.png',
          mimetype: 'image/png',
          size: 4,
          buffer: Buffer.from('test'),
        };
        expect(
          await errorCode(
            setup(state).addComment(
              PAPER_ID,
              { versionId: VERSION_ID, page: 1, x: 0.5, y: 0.5, text: 'New comment' },
              [image],
              user,
            ),
          ),
        ).toBe('CONFERENCE_FORBIDDEN');
        expect(state.storage.put).not.toHaveBeenCalled();
        expect(state.papers.addComment).not.toHaveBeenCalled();
        expect(state.notifications.notify).not.toHaveBeenCalled();
      },
    );
    it('lets only the author delete a comment', async () => {
      const state = world();
      state.papers.findComment.mockResolvedValue({
        id: VERSION_ID,
        authorId: ADVISOR.id,
        attachmentIds: ['image-1'],
      });

      expect(await errorCode(setup(state).deleteComment(PAPER_ID, VERSION_ID, STUDENT))).toBe(
        'CONFERENCE_FORBIDDEN',
      );
      await setup(state).deleteComment(PAPER_ID, VERSION_ID, ADVISOR);
      expect(state.storage.remove).toHaveBeenCalledWith(['image-1']);
    });

    it('accepts raster images only', async () => {
      const svg: UploadedFile = {
        originalname: 'x.svg',
        mimetype: 'image/svg+xml',
        size: 10,
        buffer: Buffer.from('<svg/>'),
      };
      const input = { versionId: VERSION_ID, page: 1, x: 0.5, y: 0.5, text: '' };
      expect(await errorCode(setup(world()).addComment(PAPER_ID, input, [svg], ADVISOR))).toBe(
        'VALIDATION_FAILED',
      );
    });
  });
});

describe('isPastDeadline', () => {
  it('closes at the end of the deadline day, Vietnam time', () => {
    expect(isPastDeadline('2026-05-01', Date.parse('2026-05-01T16:59:59Z'))).toBe(false);
    expect(isPastDeadline('2026-05-01', Date.parse('2026-05-01T17:00:00Z'))).toBe(true);
    expect(isPastDeadline(null)).toBe(false);
  });
});
