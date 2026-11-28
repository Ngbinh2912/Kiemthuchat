import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuditAction, FlowAuditService } from '../../../src/flow/flow-audit.service';
import { FlowController } from '../../../src/flow/flow.controller';
import { FlowService } from '../../../src/flow/flow.service';
import { FlowVersionService } from '../../../src/flow/flow-version.service';
import { CanvasAnalysisService } from '../../../src/flow/canvas-analysis.service';
import { TemplateGeneratorService } from '../../../src/flow/template-generator.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { CanvasGateway } from '../../../src/canvas/canvas.gateway';

describe('Part 4 - Canvas Audit Log & Change Detection (FlowAuditService & FlowController)', () => {
  let auditService: FlowAuditService;
  let flowController: FlowController;

  const prismaMock = {
    flow: {
      findUnique: jest.fn(),
    },
    flowVersion: {
      findUnique: jest.fn(),
    },
    flowAuditLog: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [FlowController],
      providers: [
        FlowAuditService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: FlowService, useValue: {} },
        { provide: FlowVersionService, useValue: {} },
        { provide: CanvasAnalysisService, useValue: {} },
        { provide: TemplateGeneratorService, useValue: {} },
        { provide: CanvasGateway, useValue: {} },
      ],
    }).compile();

    auditService = module.get<FlowAuditService>(FlowAuditService);
    flowController = module.get<FlowController>(FlowController);
  });

  it('TC_AUDIT_001: FlowAuditService.logSave creates SAVE audit entry with node and edge counts', async () => {
    prismaMock.flowAuditLog.create.mockImplementation(({ data }) => Promise.resolve({ id: 'a1', ...data }));

    const res = await auditService.logSave('f1', 'u1', 'v1', { nodeCount: 3, edgeCount: 2 });

    expect(res.action).toBe(AuditAction.SAVE);
    expect((res.details as any).message).toBe('Saved canvas with 3 nodes and 2 edges');
  });

  it('TC_AUDIT_002: FlowAuditService.logCreation creates CREATED audit entry', async () => {
    prismaMock.flowAuditLog.create.mockImplementation(({ data }) => Promise.resolve({ id: 'a1', ...data }));

    const res = await auditService.logCreation('f1', 'u1');

    expect(res.action).toBe(AuditAction.CREATED);
    expect((res.details as any).message).toBe('Canvas created');
  });

  it('TC_AUDIT_003: FlowAuditService.getAuditLog returns paginated logs and total count', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowAuditLog.findMany.mockResolvedValue([{ id: 'a1' }]);
    prismaMock.flowAuditLog.count.mockResolvedValue(1);

    const res = await auditService.getAuditLog('f1', 'u1', 20, 5);

    expect(prismaMock.flowAuditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 20, skip: 5 }),
    );
    expect(res).toEqual({ logs: [{ id: 'a1' }], total: 1 });
  });

  it('TC_AUDIT_004: FlowAuditService.getAuditLog throws NotFoundException and ForbiddenException', async () => {
    prismaMock.flow.findUnique.mockResolvedValue(null);
    await expect(auditService.getAuditLog('f1', 'u1')).rejects.toThrow(NotFoundException);

    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2' });
    await expect(auditService.getAuditLog('f1', 'u1')).rejects.toThrow(ForbiddenException);
  });

  it('TC_AUDIT_005: FlowAuditService.getChangesBetweenVersions returns logs ordered asc between timestamps', async () => {
    const t1 = new Date('2026-01-01T10:00:00Z');
    const t2 = new Date('2026-01-01T11:00:00Z');
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce({ id: 'v2', flowId: 'f1', createdAt: t2 })
      .mockResolvedValueOnce({ id: 'v1', flowId: 'f1', createdAt: t1 });
    prismaMock.flowAuditLog.findMany.mockResolvedValue([{ id: 'a1' }]);

    const res = await auditService.getChangesBetweenVersions('v2', 'v1');

    expect(prismaMock.flowAuditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { flowId: 'f1', timestamp: { gte: t1, lte: t2 } },
        orderBy: { timestamp: 'asc' },
      }),
    );
    expect(res).toEqual([{ id: 'a1' }]);
  });

  it('TC_AUDIT_006: FlowAuditService.getChangesBetweenVersions throws ForbiddenException for different flows', async () => {
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce({ id: 'v1', flowId: 'f1', createdAt: new Date() })
      .mockResolvedValueOnce({ id: 'v2', flowId: 'f2', createdAt: new Date() });

    await expect(auditService.getChangesBetweenVersions('v1', 'v2')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('TC_AUDIT_007: FlowAuditService.logRevert logs REVERT action with version numbers', async () => {
    prismaMock.flowVersion.findUnique
      .mockResolvedValueOnce({ id: 'v1', versionNumber: 1 })
      .mockResolvedValueOnce({ id: 'v3', versionNumber: 3 });
    prismaMock.flowAuditLog.create.mockImplementation(({ data }) => Promise.resolve({ id: 'a1', ...data }));

    const res = await auditService.logRevert('f1', 'u1', 'v1', 'v3');

    expect(res.action).toBe(AuditAction.REVERT);
    expect((res.details as any).message).toBe('Reverted from version 1 to version 3');
  });

  it('TC_AUDIT_008: FlowAuditService.detectAndLogChanges logs NODE_ADDED, NODE_DELETED, EDGE_ADDED, EDGE_DELETED', async () => {
    prismaMock.flowAuditLog.create.mockResolvedValue({ id: 'a' });

    const count = await auditService.detectAndLogChanges(
      'f1',
      'u1',
      [{ id: 'n1', type: 'textNode', position: { x: 0, y: 0 }, data: {} }],
      [{ id: 'e1', source: 'n1', target: 'n2' }],
      [{ id: 'n2', type: 'stickyNote', position: { x: 10, y: 10 }, data: {} }],
      [{ id: 'e2', source: 'n2', target: 'n3' }],
    );

    expect(count).toBe(4);
    expect(prismaMock.flowAuditLog.create).toHaveBeenCalledTimes(4);
  });

  it('TC_AUDIT_009: FlowAuditService.detectAndLogChanges logs NODE_MOVED and NODE_UPDATED separately', async () => {
    prismaMock.flowAuditLog.create.mockResolvedValue({ id: 'a' });

    const count = await auditService.detectAndLogChanges(
      'f1',
      'u1',
      [
        { id: 'n1', type: 'textNode', position: { x: 0, y: 0 }, data: { text: 'a' } },
        { id: 'n2', type: 'textNode', position: { x: 0, y: 0 }, data: { text: 'b' } },
      ],
      [],
      [
        { id: 'n1', type: 'textNode', position: { x: 50, y: 0 }, data: { text: 'a' } },
        { id: 'n2', type: 'textNode', position: { x: 0, y: 0 }, data: { text: 'b2' } },
      ],
      [],
    );

    expect(count).toBe(2);
  });

  it('TC_AUDIT_010: FlowAuditService.detectAndLogChanges logs both NODE_MOVED and NODE_UPDATED when same node moves and edits', async () => {
    prismaMock.flowAuditLog.create.mockResolvedValue({ id: 'a' });

    const count = await auditService.detectAndLogChanges(
      'f1',
      'u1',
      [{ id: 'n1', type: 'textNode', position: { x: 0, y: 0 }, data: { text: 'old' } }],
      [],
      [{ id: 'n1', type: 'textNode', position: { x: 100, y: 50 }, data: { text: 'new' } }],
      [],
    );

    expect(count).toBe(2);
  });

  it('TC_AUDIT_011: FlowAuditService.detectAndLogChanges logs EDGE_UPDATED when edge label changes', async () => {
    prismaMock.flowAuditLog.create.mockResolvedValue({ id: 'a' });

    const count = await auditService.detectAndLogChanges(
      'f1',
      'u1',
      [],
      [{ id: 'e1', source: 'n1', target: 'n2', label: 'old' }],
      [],
      [{ id: 'e1', source: 'n1', target: 'n2', label: 'new' }],
    );

    expect(count).toBe(1);
    expect(prismaMock.flowAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: AuditAction.EDGE_UPDATED }),
      }),
    );
  });

  it('TC_AUDIT_012: FlowController.getAuditLog parses limit and offset query params', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flowAuditLog.findMany.mockResolvedValue([]);
    prismaMock.flowAuditLog.count.mockResolvedValue(0);

    const res = await flowController.getAuditLog({ user: { userId: 'u1' } }, 'f1', '10', '2');

    expect(prismaMock.flowAuditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 10, skip: 2 }),
    );
    expect(res).toEqual({ success: true, data: { logs: [], total: 0 } });
  });
});
