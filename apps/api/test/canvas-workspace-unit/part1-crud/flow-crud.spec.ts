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

describe('Part 1 - Canvas Workspace CRUD (FlowService & FlowController)', () => {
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
    createVersion: jest.fn(),
    createVersionForCollaborator: jest.fn(),
    getLatestVersion: jest.fn(),
    getVersions: jest.fn(),
    getVersion: jest.fn(),
    revertToVersion: jest.fn(),
    compareWithCurrent: jest.fn(),
    compareVersions: jest.fn(),
  };

  const auditServiceMock = {
    logCreation: jest.fn(),
    logSave: jest.fn(),
    detectAndLogChanges: jest.fn(),
    logRevert: jest.fn(),
    getAuditLog: jest.fn(),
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
        { provide: CanvasGateway, useValue: { notifyCanvasSaved: jest.fn() } },
      ],
    }).compile();

    flowService = module.get<FlowService>(FlowService);
    flowController = module.get<FlowController>(FlowController);
  });

  it('TC_CRUD_001: FlowService.findAll returns user canvases ordered by updatedAt desc', async () => {
    const flows = [{ id: 'f1', userId: 'u1', name: 'Canvas 1' }];
    prismaMock.flow.findMany.mockResolvedValue(flows);

    const result = await flowService.findAll('u1');

    expect(prismaMock.flow.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      orderBy: { updatedAt: 'desc' },
    });
    expect(result).toEqual(flows);
  });

  it('TC_CRUD_002: FlowService.findOne returns canvas when owned by user', async () => {
    const flow = { id: 'f1', userId: 'u1', name: 'Canvas 1' };
    prismaMock.flow.findUnique.mockResolvedValue(flow);

    const result = await flowService.findOne('u1', 'f1');

    expect(result).toEqual(flow);
  });

  it('TC_CRUD_003: FlowService.findOne throws NotFoundException when canvas does not exist', async () => {
    prismaMock.flow.findUnique.mockResolvedValue(null);

    await expect(flowService.findOne('u1', 'missing')).rejects.toThrow(NotFoundException);
  });

  it('TC_CRUD_004: FlowService.findOne throws ForbiddenException when user is not owner', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2', name: 'Other' });

    await expect(flowService.findOne('u1', 'f1')).rejects.toThrow(ForbiddenException);
  });

  it('TC_CRUD_005: FlowService.create creates canvas with empty nodes/edges and logs creation', async () => {
    const created = { id: 'f1', userId: 'u1', name: 'New Canvas', nodes: [], edges: [] };
    prismaMock.flow.create.mockResolvedValue(created);
    auditServiceMock.logCreation.mockResolvedValue({});

    const result = await flowService.create('u1', { name: 'New Canvas', description: 'Desc' });

    expect(prismaMock.flow.create).toHaveBeenCalledWith({
      data: { name: 'New Canvas', description: 'Desc', userId: 'u1', nodes: [], edges: [] },
    });
    expect(auditServiceMock.logCreation).toHaveBeenCalledWith('f1', 'u1');
    expect(result).toEqual(created);
  });

  it('TC_CRUD_006: FlowService.create rejects whitespace-only canvas name', async () => {
    prismaMock.flow.create.mockResolvedValue({ id: 'f1', userId: 'u1', name: '   ' });
    auditServiceMock.logCreation.mockResolvedValue({});

    await expect(flowService.create('u1', { name: '   ' })).rejects.toThrow(BadRequestException);
  });

  it('TC_CRUD_007: FlowService.update creates version and audit logs on manual save with nodes', async () => {
    const existing = { id: 'f1', userId: 'u1', nodes: [{ id: 'n1' }], edges: [] };
    const newNodes = [{ id: 'n1' }, { id: 'n2' }];
    prismaMock.flow.findUnique.mockResolvedValue(existing);
    versionServiceMock.createVersion.mockResolvedValue({ id: 'v1' });
    auditServiceMock.logSave.mockResolvedValue({});
    auditServiceMock.detectAndLogChanges.mockResolvedValue(1);
    prismaMock.flow.update.mockResolvedValue({ ...existing, nodes: newNodes });

    const result = await flowService.update(
      'u1',
      'f1',
      { nodes: newNodes, isManualSave: true },
      true,
    );

    expect(versionServiceMock.createVersion).toHaveBeenCalledWith(
      'f1',
      'u1',
      newNodes,
      [],
      undefined,
      false,
    );
    expect(auditServiceMock.logSave).toHaveBeenCalledWith('f1', 'u1', 'v1', {
      nodeCount: 2,
      edgeCount: 0,
    });
    expect(auditServiceMock.detectAndLogChanges).toHaveBeenCalled();
    expect(result.nodes).toEqual(newNodes);
  });

  it('TC_CRUD_008: FlowService.update skips version and audit hooks when isManualSave is false', async () => {
    const existing = { id: 'f1', userId: 'u1', nodes: [], edges: [] };
    prismaMock.flow.findUnique.mockResolvedValue(existing);
    prismaMock.flow.update.mockResolvedValue({ ...existing, name: 'Auto' });

    const result = await flowService.update('u1', 'f1', { name: 'Auto' }, false);

    expect(versionServiceMock.createVersion).not.toHaveBeenCalled();
    expect(auditServiceMock.logSave).not.toHaveBeenCalled();
    expect(result.name).toBe('Auto');
  });

  it('TC_CRUD_009: FlowService.update rejects whitespace-only name update', async () => {
    const existing = { id: 'f1', userId: 'u1', nodes: [], edges: [] };
    prismaMock.flow.findUnique.mockResolvedValue(existing);
    prismaMock.flow.update.mockResolvedValue({ ...existing, name: '   ' });

    await expect(flowService.update('u1', 'f1', { name: '   ' }, false)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('TC_CRUD_010: FlowService.remove deletes owned canvas', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.delete.mockResolvedValue({ id: 'f1' });

    const result = await flowService.remove('u1', 'f1');

    expect(prismaMock.flow.delete).toHaveBeenCalledWith({ where: { id: 'f1' } });
    expect(result).toEqual({ id: 'f1' });
  });

  it('TC_CRUD_011: FlowService.remove throws ForbiddenException when user is not owner', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u2' });

    await expect(flowService.remove('u1', 'f1')).rejects.toThrow(ForbiddenException);
  });

  it('TC_CRUD_012: FlowController.findAll wraps service result with success true', async () => {
    prismaMock.flow.findMany.mockResolvedValue([{ id: 'f1' }]);

    const res = await flowController.findAll({ user: { userId: 'u1' } });

    expect(res).toEqual({ success: true, data: [{ id: 'f1' }] });
  });

  it('TC_CRUD_013: FlowController.create and update forward userId and isManualSave flag', async () => {
    prismaMock.flow.create.mockResolvedValue({ id: 'f1', name: 'C1' });
    auditServiceMock.logCreation.mockResolvedValue({});
    const created = await flowController.create({ user: { userId: 'u1' } }, { name: 'C1' });
    expect(created).toEqual({ success: true, data: { id: 'f1', name: 'C1' } });

    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1', nodes: [], edges: [] });
    prismaMock.flow.update.mockResolvedValue({ id: 'f1', name: 'C2' });
    const updated = await flowController.update({ user: { userId: 'u1' } }, 'f1', { name: 'C2' });
    expect(updated).toEqual({ success: true, data: { id: 'f1', name: 'C2' } });
  });

  it('TC_CRUD_014: FlowController.remove returns success message after deletion', async () => {
    prismaMock.flow.findUnique.mockResolvedValue({ id: 'f1', userId: 'u1' });
    prismaMock.flow.delete.mockResolvedValue({ id: 'f1' });

    const res = await flowController.remove({ user: { userId: 'u1' } }, 'f1');

    expect(res).toEqual({ success: true, message: 'Flow deleted successfully' });
  });
});
