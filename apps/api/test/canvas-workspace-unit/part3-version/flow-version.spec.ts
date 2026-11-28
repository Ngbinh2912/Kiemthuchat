import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { FlowVersionService } from '../../../src/flow/flow-version.service';
import { FlowController } from '../../../src/flow/flow.controller';
import { FlowService } from '../../../src/flow/flow.service';
import { FlowAuditService } from '../../../src/flow/flow-audit.service';
import { CanvasAnalysisService } from '../../../src/flow/canvas-analysis.service';
import { TemplateGeneratorService } from '../../../src/flow/template-generator.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { CanvasGateway } from '../../../src/canvas/canvas.gateway';

describe('Part 3 - Version Control & Diff (FlowVersionService & FlowController)', () => {
  let versionService: FlowVersionService;
  let flowController: FlowController;

  const prismaMock = {
    flow: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    flowVersion: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
  };

  const auditServiceMock = {
    logRevert: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [FlowController],
      providers: [
        FlowVersionService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: FlowService, useValue: {} },
        { provide: FlowAuditService, useValue: auditServiceMock },
        { provide: CanvasAnalysisService, useValue: {} },
        { provide: TemplateGeneratorService, useValue: {} },
        { provide: CanvasGateway, useValue: {} },
      ],
    }).compile();

    versionService = module.get<FlowVersionService>(FlowVersionService);
    flowController = module.get<FlowController>(FlowController);
  });

  it('TC_VER_001: FlowVersionService.createVersion increments versionNumber from latest', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowVersion.findFirst.mockResolvedValue({ versionNumber: 2 });
    prismaMock.flowVersion.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'v3', ...data }),
    );

    const res = await versionService.createVersion('f1', 'u1', [{ id: 'n1' }], [], 'Save v3', false);

    expect(res.versionNumber).toBe(3);
    expect(res.description).toBe('Save v3');
  });

  it('TC_VER_002: FlowVersionService.createVersion throws NotFoundException when flow missing', async () => {
    prismaMock.flow.findUnique.mockResolvedValue(null);

    await expect(versionService.createVersion('missing', 'u1', [], [])).rejects.toThrow(
      NotFoundException,
    );
  });

  it('TC_VER_003: FlowVersionService.createVersion throws ForbiddenException for non-owner', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2' });

    await expect(versionService.createVersion('f1', 'u1', [], [])).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('TC_VER_004: FlowVersionService.createVersionForCollaborator creates version without ownership check', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowVersion.findFirst.mockResolvedValue(null);
    prismaMock.flowVersion.create.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'v1', ...data }),
    );

    const res = await versionService.createVersionForCollaborator('f1', 'u2', [], []);

    expect(res.versionNumber).toBe(1);
    expect(res.createdBy).toBe('u2');
  });

  it('TC_VER_005: FlowVersionService.getVersions returns non-autosave versions ordered desc', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    const list = [{ id: 'v2', versionNumber: 2 }];
    prismaMock.flowVersion.findMany.mockResolvedValue(list);

    const res = await versionService.getVersions('f1', 'u1');

    expect(prismaMock.flowVersion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { flowId: 'f1', isAutoSave: false },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(res).toEqual(list);
  });

  it('TC_VER_006: FlowVersionService.getVersion throws NotFoundException and ForbiddenException appropriately', async () => {
    prismaMock.flowVersion.findUnique.mockResolvedValue(null);
    await expect(versionService.getVersion('v1', 'u1')).rejects.toThrow(NotFoundException);

    prismaMock.flowVersion.findUnique.mockResolvedValue({ id: 'v1', flow: { userId: 'u2' } });
    await expect(versionService.getVersion('v1', 'u1')).rejects.toThrow(ForbiddenException);
  });

  it('TC_VER_007: FlowVersionService.revertToVersion updates flow and creates revert snapshot', async () => {
    const targetVersion = {
      id: 'v1',
      flowId: 'f1',
      versionNumber: 1,
      nodes: [{ id: 'n1' }],
      edges: [],
      flow: { userId: 'u1' },
    };
    prismaMock.flowVersion.findUnique.mockResolvedValue(targetVersion);
    prismaMock.flow.update.mockResolvedValue({ id: 'f1', nodes: [{ id: 'n1' }], edges: [] });
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowVersion.findFirst.mockResolvedValue({ versionNumber: 2 });
    prismaMock.flowVersion.create.mockResolvedValue({
      id: 'v3',
      versionNumber: 3,
      description: 'Reverted to version 1',
    });

    const res = await versionService.revertToVersion('f1', 'v1', 'u1');

    expect(res.version.versionNumber).toBe(3);
    expect(res.revertedFrom).toEqual(targetVersion);
  });

  it('TC_VER_008: FlowVersionService.revertToVersion throws ForbiddenException when version belongs to other flow', async () => {
    prismaMock.flowVersion.findUnique.mockResolvedValue({
      id: 'v1',
      flowId: 'f2',
      flow: { userId: 'u1' },
    });

    await expect(versionService.revertToVersion('f1', 'v1', 'u1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('TC_VER_009: FlowVersionService.compareVersions detects added, removed, and modified nodes and edges', async () => {
    const v1 = {
      id: 'v1',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [{ id: 'n1', data: 'a' }, { id: 'n2', data: 'b' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    };
    const v2 = {
      id: 'v2',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [{ id: 'n1', data: 'a-mod' }, { id: 'n3', data: 'c' }],
      edges: [{ id: 'e2', source: 'n1', target: 'n3' }],
    };
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(v2);

    const diff = await versionService.compareVersions('v1', 'v2', 'u1');

    expect(diff.added.nodes).toEqual([{ id: 'n3', data: 'c' }]);
    expect(diff.removed.nodes).toEqual([{ id: 'n2', data: 'b' }]);
    expect(diff.modified.nodes).toHaveLength(1);
    expect(diff.added.edges).toEqual([{ id: 'e2', source: 'n1', target: 'n3' }]);
    expect(diff.removed.edges).toEqual([{ id: 'e1', source: 'n1', target: 'n2' }]);
  });

  it('TC_VER_010: FlowVersionService.compareVersions ignores object key insertion order in equal nodes', async () => {
    const v1 = {
      id: 'v1',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [{ id: 'n1', data: { label: 'A', color: 'red' } }],
      edges: [],
    };
    const v2 = {
      id: 'v2',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [{ id: 'n1', data: { color: 'red', label: 'A' } }],
      edges: [],
    };
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(v2);

    const diff = await versionService.compareVersions('v1', 'v2', 'u1');

    expect(diff.modified.nodes).toHaveLength(0);
  });

  it('TC_VER_011: FlowVersionService.compareVersions rejects comparing versions from different flows', async () => {
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce({ id: 'v1', flowId: 'f1', flow: { userId: 'u1' }, nodes: [], edges: [] })
      .mockResolvedValueOnce({ id: 'v2', flowId: 'f2', flow: { userId: 'u1' }, nodes: [], edges: [] });

    await expect(versionService.compareVersions('v1', 'v2', 'u1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('TC_VER_012: FlowVersionService.compareWithCurrent diffs version against current flow state', async () => {
    prismaMock.flowVersion.findUnique.mockResolvedValue({
      id: 'v1',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [{ id: 'n1', data: 'old' }],
      edges: [],
    });
    prismaMock.flow.findUnique.mockResolvedValue({
      id: 'f1',
      nodes: [{ id: 'n1', data: 'new' }, { id: 'n2', data: 'added' }],
      edges: [{ id: 'e1' }],
    });

    const diff = await versionService.compareWithCurrent('v1', 'u1');

    expect(diff.added.nodes).toEqual([{ id: 'n2', data: 'added' }]);
    expect(diff.modified.nodes).toHaveLength(1);
    expect(diff.added.edges).toEqual([{ id: 'e1' }]);
  });

  it('TC_VER_013: FlowVersionService.compareWithCurrent throws NotFoundException if current flow deleted', async () => {
    prismaMock.flowVersion.findUnique.mockResolvedValue({
      id: 'v1',
      flowId: 'f1',
      flow: { userId: 'u1' },
      nodes: [],
      edges: [],
    });
    prismaMock.flow.findUnique.mockResolvedValue(null);

    await expect(versionService.compareWithCurrent('v1', 'u1')).rejects.toThrow(NotFoundException);
  });

  it('TC_VER_014: FlowController.revertToVersion logs audit revert and returns message', async () => {
    const targetVersion = {
      id: 'v1',
      flowId: 'f1',
      versionNumber: 1,
      nodes: [],
      edges: [],
      flow: { userId: 'u1' },
    };
    prismaMock.flowVersion.findUnique.mockResolvedValue(targetVersion);
    prismaMock.flow.update.mockResolvedValue({ id: 'f1' });
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowVersion.findFirst.mockResolvedValue({ versionNumber: 1 });
    prismaMock.flowVersion.create.mockResolvedValue({ id: 'v2', versionNumber: 2 });
    auditServiceMock.logRevert.mockResolvedValue({});

    const res = await flowController.revertToVersion({ user: { userId: 'u1' } }, 'f1', 'v1');

    expect(auditServiceMock.logRevert).toHaveBeenCalledWith('f1', 'u1', 'v1', 'v2');
    expect(res.success).toBe(true);
    expect(res.message).toBe('Reverted to version 1');
  });
});
