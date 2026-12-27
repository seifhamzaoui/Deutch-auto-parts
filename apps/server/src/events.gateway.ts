import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthService } from './auth.service';

/**
 * Prévient les autres postes qu'une donnée a changé. Seul le nom de l'entité est envoyé :
 * chaque poste relit ensuite l'API, qui applique ses propres droits.
 */
@WebSocketGateway()
export class EventsGateway implements OnGatewayConnection {
  @WebSocketServer() private server: Server;

  constructor(private auth: AuthService) {}

  async handleConnection(socket: Socket) {
    const user = await this.auth.resolve(socket.handshake.auth?.token).catch(() => null);
    if (!user) {
      socket.disconnect(true);
      return;
    }
    await socket.join(['authenticated', `user:${user.id}`]);
    socket.emit('ready');
  }

  changed(entity: string) {
    this.server.to('authenticated').emit('changed', entity);
  }

  disconnectAll() {
    this.server.disconnectSockets(true);
  }

  disconnectUser(userId: number) {
    this.server.in(`user:${userId}`).disconnectSockets(true);
  }
}
