import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { FlowService } from '../../../src/flow/flow.service';
import { FlowController } from '../../../src/flow/flow.controller';
import { FlowVersionService } from '../../../src/flow/flow-version.service';
import { FlowAuditService } from '../../../src/flow/flow-audit.service';
import { CanvasAnalysisService } from '../../../src/flow/canvas-analysis.service';
import { TemplateGeneratorService } from '../../../src/flow/template-generator.service';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { CanvasGateway } from '../../../src/canvas/canvas.gateway';

describe('Part 2 - Canvas Sharing & Permissions (FlowService & FlowController)', () => {
  let flowService: FlowService;
  let flowController: FlowController;

  const prismaMock = {
    flow: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    apiKey: { findFirst: jest.fn() },
    user: { findUnique: jest.fn() },
  };

  const versionServiceMock = {
    createVersionForCollaborator: jest.fn(),
    getLatestVersion: jest.fn(),
  };

  const auditServiceMock = {
    logSave: jest.fn(),
    detectAndLogChanges: jest.fn(),
  };

  const canvasGatewayMock = {
    notifyCanvasSaved: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [FlowController],
      providers: [
        FlowService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: FlowVersionService, useValue: versionServiceMock },
        { provide: FlowAuditService, useValue: auditServiceMock },
        { provide: CanvasAnalysisService, useValue: {} },
        { provide: TemplateGeneratorService, useValue: {} },
        { provide: CanvasGateway, useValue: canvasGatewayMock },
      ],
    }).compile();

    flowService = module.get<FlowService>(FlowService);
    flowController = module.get<FlowController>(FlowController);
  });

  it('TC_SHARE_001: FlowService.generateShareLink sets isPublic, token, and VIEW permission', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.update.mockImplementation(({ data }) =>
      Promise.resolve({ id: 'f1', userId: 'u1', ...data }),
    );

    const res = await flowService.generateShareLink('u1', 'f1', 'VIEW');

    expect(res.isPublic).toBe(true);
    expect(res.sharePermission).toBe('VIEW');
    expect(typeof res.shareToken).toBe('string');
    expect(res.shareToken.length).toBe(32);
  });

  it('TC_SHARE_002: FlowService.generateShareLink throws ForbiddenException for non-owner', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2' });

    await expect(flowService.generateShareLink('u1', 'f1', 'EDIT')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('TC_SHARE_003: FlowService.generateShareLink rejects unsupported permission value at runtime', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.update.mockResolvedValue({ id: 'f1', isPublic: true, sharePermission: 'ADMIN' });

    await expect(flowService.generateShareLink('u1', 'f1', 'ADMIN' as any)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('TC_SHARE_004: FlowService.revokeShareLink clears shareToken and sets isPublic false', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.update.mockResolvedValue({ id: 'f1', isPublic: false, shareToken: null });

    const res = await flowService.revokeShareLink('u1', 'f1');

    expect(prismaMock.flow.update).toHaveBeenCalledWith({
      where: { id: 'f1' },
      data: { isPublic: false, shareToken: null },
    });
    expect(res.isPublic).toBe(false);
    expect(res.shareToken).toBeNull();
  });

  it('TC_SHARE_005: FlowService.findByShareToken returns public shared canvas with owner info', async () => {
    const shared = {
      id: 'f1',
      isPublic: true,
      shareToken: 'tok123',
      user: { id: 'u1', name: 'Minh Anh', avatar: null },
    };
    prismaMock.flow.findUnique.mockResolvedValue(shared);

    const res = await flowService.findByShareToken('tok123');

    expect(res).toEqual(shared);
  });

  it('TC_SHARE_006: FlowService.findByShareToken throws NotFoundException for unknown token', async () => {
    prismaMock.flow.findUnique.mockResolvedValue(null);

    await expect(flowService.findByShareToken('unknown')).rejects.toThrow(NotFoundException);
  });

  it('TC_SHARE_007: FlowService.findByShareToken throws ForbiddenException when canvas is no longer public', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', isPublic: false, shareToken: 'tok' });

    await expect(flowService.findByShareToken('tok')).rejects.toThrow(ForbiddenException);
  });

  it('TC_SHARE_008: FlowService.updateSharedFlow throws ForbiddenException when permission is VIEW', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({
      id: 'f1',
      isPublic: true,
      sharePermission: 'VIEW',
    });

    await expect(
      flowService.updateSharedFlow('tok', 'u2', { name: 'Hack' }, false),
    ).rejects.toThrow(ForbiddenException);
  });

  it('TC_SHARE_009: FlowService.updateSharedFlow saves collaborator version and audit log on manual save', async () => {
    const flow = {
      id: 'f1',
      isPublic: true,
      sharePermission: 'EDIT',
      nodes: [{ id: 'n1' }],
      edges: [],
    };
    const newNodes = [{ id: 'n1' }, { id: 'n2' }];
    prismaMock.flow.findUnique.mockResolvedValue(flow);
    versionServiceMock.createVersionForCollaborator.mockResolvedValue({ id: 'v2' });
    auditServiceMock.logSave.mockResolvedValue({});
    auditServiceMock.detectAndLogChanges.mockResolvedValue(1);
    prismaMock.flow.update.mockResolvedValue({ ...flow, nodes: newNodes });

    const res = await flowService.updateSharedFlow(
      'tok',
      'u2',
      { nodes: newNodes, isManualSave: true },
      true,
    );

    expect(versionServiceMock.createVersionForCollaborator).toHaveBeenCalledWith(
      'f1',
      'u2',
      newNodes,
      [],
      undefined,
      false,
    );
    expect(auditServiceMock.logSave).toHaveBeenCalledWith('f1', 'u2', 'v2', {
      nodeCount: 2,
      edgeCount: 0,
    });
    expect(res.nodes).toEqual(newNodes);
  });

  it('TC_SHARE_010: FlowController.updateSharedFlow notifies CanvasGateway on manual save', async () => {
    const flow = { id: 'f1', isPublic: true, sharePermission: 'EDIT', nodes: [], edges: [] };
    prismaMock.flow.findUnique.mockResolvedValue(flow);
    versionServiceMock.createVersionForCollaborator.mockResolvedValue({ id: 'v3' });
    auditServiceMock.logSave.mockResolvedValue({});
    prismaMock.flow.update.mockResolvedValue(flow);
    versionServiceMock.getLatestVersion.mockResolvedValue({ versionNumber: 3 });
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Hoang Nam' });

    const res = await flowController.updateSharedFlow(
      { user: { userId: 'u2' } },
      'tok',
      { nodes: [{ id: 'n1' }], isManualSave: true },
    );

    expect(canvasGatewayMock.notifyCanvasSaved).toHaveBeenCalledWith('f1', 'u2', 'Hoang Nam', 3);
    expect(res).toEqual({ success: true, data: flow });
  });

  it('TC_SHARE_011: FlowController.updateSharedFlow succeeds even if WebSocket notification throws', async () => {
    const flow = { id: 'f1', isPublic: true, sharePermission: 'EDIT', nodes: [], edges: [] };
    prismaMock.flow.findUnique.mockResolvedValue(flow);
    versionServiceMock.createVersionForCollaborator.mockResolvedValue({ id: 'v3' });
    auditServiceMock.logSave.mockResolvedValue({});
    prismaMock.flow.update.mockResolvedValue(flow);
    versionServiceMock.getLatestVersion.mockRejectedValue(new Error('WS error'));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await flowController.updateSharedFlow(
      { user: { userId: 'u2' } },
      'tok',
      { nodes: [{ id: 'n1' }], isManualSave: true },
    );

    expect(res).toEqual({ success: true, data: flow });
    errSpy.mockRestore();
  });

  it('TC_SHARE_012: FlowController.generateShareLink and revokeShareLink return wrapped responses', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.update.mockResolvedValue({ id: 'f1', isPublic: true, sharePermission: 'EDIT' });

    const genRes = await flowController.generateShareLink({ user: { userId: 'u1' } }, 'f1', {});
    expect(genRes.success).toBe(true);

    prismaMock.flow.update.mockResolvedValue({ id: 'f1', isPublic: false, shareToken: null });
    const revRes = await flowController.revokeShareLink({ user: { userId: 'u1' } }, 'f1');
    expect(revRes.success).toBe(true);
  });
});
