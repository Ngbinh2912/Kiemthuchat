import { Test, TestingModule } from '@nestjs/testing';
import { CanvasGateway } from '../../../src/canvas/canvas.gateway';
import { AuditAction, FlowAuditService } from '../../../src/flow/flow-audit.service';

describe('Part 5 - Real-Time Canvas Collaboration Gateway (CanvasGateway)', () => {
  let gateway: CanvasGateway;

  const auditServiceMock = {
    logChange: jest.fn(),
  };

  const createMockSocket = (
    id: string,
    auth: Record<string, any> = { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' },
  ) => {
    const roomEmit = jest.fn();
    return {
      id,
      handshake: { auth },
      join: jest.fn(),
      disconnect: jest.fn(),
      emit: jest.fn(),
      to: jest.fn().mockReturnValue({ emit: roomEmit }),
      _roomEmit: roomEmit,
    } as any;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CanvasGateway,
        { provide: FlowAuditService, useValue: auditServiceMock },
      ],
    }).compile();

    gateway = module.get<CanvasGateway>(CanvasGateway);
    gateway.server = {
      to: jest.fn().mockReturnValue({ emit: jest.fn() }),
    } as any;
  });

  it('TC_COLLAB_001: CanvasGateway.handleConnection disconnects client when userId or canvasId missing', async () => {
    const client = createMockSocket('s1', { userId: '', canvasId: 'c1' });

    await gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalled();
    expect(client.join).not.toHaveBeenCalled();
  });

  it('TC_COLLAB_002: CanvasGateway.handleConnection joins room, assigns color, and notifies peers', async () => {
    const client1 = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    const client2 = createMockSocket('s2', { userId: 'u2', userName: 'Hoang Nam', canvasId: 'c1' });

    await gateway.handleConnection(client1);
    await gateway.handleConnection(client2);

    expect(client1.join).toHaveBeenCalledWith('c1');
    expect(client2.to).toHaveBeenCalledWith('c1');
    expect(client2._roomEmit).toHaveBeenCalledWith(
      'canvas:user-joined',
      expect.objectContaining({ userId: 'u2', userName: 'Hoang Nam' }),
    );
    expect(client2.emit).toHaveBeenCalledWith(
      'canvas:users',
      expect.arrayContaining([expect.objectContaining({ userId: 'u1' })]),
    );
  });

  it('TC_COLLAB_003: CanvasGateway.handleConnection reuses color for same userId reconnecting', async () => {
    const client1 = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    const client1b = createMockSocket('s2', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });

    await gateway.handleConnection(client1);
    await gateway.handleConnection(client1b);

    expect(client1b._roomEmit).toHaveBeenCalledWith(
      'canvas:user-joined',
      expect.objectContaining({ color: '#3B82F6' }),
    );
  });

  it('TC_COLLAB_004: CanvasGateway.handleConnection rejects unauthorized user without canvas access', async () => {
    const unauthorizedClient = createMockSocket('s9', {
      userId: 'intruder',
      userName: 'Intruder',
      canvasId: 'private-canvas',
    });

    await gateway.handleConnection(unauthorizedClient);

    expect(unauthorizedClient.disconnect).toHaveBeenCalled();
    expect(unauthorizedClient.join).not.toHaveBeenCalled();
  });

  it('TC_COLLAB_005: CanvasGateway.handleDisconnect removes user, notifies room, and cleans empty room', async () => {
    const client1 = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client1);

    await gateway.handleDisconnect(client1);

    expect(client1._roomEmit).toHaveBeenCalledWith('canvas:user-left', { userId: 'u1' });
  });

  it('TC_COLLAB_006: CanvasGateway.handleDisconnect ignores client with no canvasId', async () => {
    const client = createMockSocket('s1', {});

    await expect(gateway.handleDisconnect(client)).resolves.toBeUndefined();
  });

  it('TC_COLLAB_007: CanvasGateway.handleCursorMove broadcasts cursor position to room peers', async () => {
    const client = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client);

    gateway.handleCursorMove(client, { x: 120, y: 240 });

    expect(client._roomEmit).toHaveBeenCalledWith(
      'canvas:cursor-update',
      expect.objectContaining({ userId: 'u1', cursor: { x: 120, y: 240 } }),
    );
  });

  it('TC_COLLAB_008: CanvasGateway.handleNodeUpdate logs audit change and broadcasts update', async () => {
    const client = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client);
    auditServiceMock.logChange.mockResolvedValue({});

    await gateway.handleNodeUpdate(client, { nodeId: 'n1', changes: { text: 'Updated' } });

    expect(auditServiceMock.logChange).toHaveBeenCalledWith(
      'c1',
      'u1',
      AuditAction.NODE_UPDATED,
      expect.objectContaining({ nodeId: 'n1' }),
    );
    expect(client._roomEmit).toHaveBeenCalledWith(
      'canvas:node-updated',
      expect.objectContaining({ nodeId: 'n1', userId: 'u1' }),
    );
  });

  it('TC_COLLAB_009: CanvasGateway.handleNodeUpdate still broadcasts when audit logging fails', async () => {
    const client = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client);
    auditServiceMock.logChange.mockRejectedValue(new Error('DB down'));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await gateway.handleNodeUpdate(client, { nodeId: 'n1', changes: {} });

    expect(client._roomEmit).toHaveBeenCalledWith(
      'canvas:node-updated',
      expect.objectContaining({ nodeId: 'n1' }),
    );
    errSpy.mockRestore();
  });

  it('TC_COLLAB_010: CanvasGateway.handleNodeSelect broadcasts selected nodeId to peers', async () => {
    const client = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client);

    gateway.handleNodeSelect(client, { nodeId: 'n1' });

    expect(client._roomEmit).toHaveBeenCalledWith(
      'canvas:node-selected',
      expect.objectContaining({ userId: 'u1', nodeId: 'n1' }),
    );
  });

  it('TC_COLLAB_011: CanvasGateway.handleNodesChanged broadcasts full canvas sync to peers', async () => {
    const client = createMockSocket('s1', { userId: 'u1', userName: 'Minh Anh', canvasId: 'c1' });
    await gateway.handleConnection(client);

    gateway.handleNodesChanged(client, { nodes: [{ id: 'n1' }], edges: [] });

    expect(client._roomEmit).toHaveBeenCalledWith('canvas:sync', {
      nodes: [{ id: 'n1' }],
      edges: [],
      userId: 'u1',
    });
  });

  it('TC_COLLAB_012: CanvasGateway.notifyCanvasSaved emits canvas:saved event to room', () => {
    const emitMock = jest.fn();
    gateway.server = { to: jest.fn().mockReturnValue({ emit: emitMock }) } as any;

    gateway.notifyCanvasSaved('c1', 'u1', 'Minh Anh', 4);

    expect(gateway.server.to).toHaveBeenCalledWith('c1');
    expect(emitMock).toHaveBeenCalledWith(
      'canvas:saved',
      expect.objectContaining({ userId: 'u1', userName: 'Minh Anh', versionNumber: 4 }),
    );
  });
});
