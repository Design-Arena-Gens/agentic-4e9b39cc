import type { NextApiRequest } from 'next';
import type { NextApiResponse } from 'next';
import type { Server as HTTPServer } from 'http';
import type { Socket } from 'net';
import type { Server as IOServer } from 'socket.io';

import { Server as ServerIO } from 'socket.io';

type NextApiResponseWithSocket = NextApiResponse & {
  socket: Socket & {
    server: HTTPServer & {
      io?: IOServer;
    };
  };
};

export const config = {
  api: {
    bodyParser: false,
  },
};

const handler = async (_req: NextApiRequest, res: NextApiResponseWithSocket) => {
  if (!res.socket.server.io) {
    const io = new ServerIO(res.socket.server, {
      path: '/api/socket',
      cors: {
        origin: '*',
      },
    });

    io.on('connection', (socket) => {
      socket.on('broadcast-message', (payload) => {
        socket.broadcast.emit('broadcast-message', payload);
      });

      socket.on('system-log', (payload) => {
        io.emit('system-log', payload);
      });
    });

    res.socket.server.io = io;
  }

  res.end();
};

export default handler;
