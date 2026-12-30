export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(status, code, message, details) {
  throw new AppError(status, code, message, details);
}

export function asyncRoute(handler) {
  return (request, response, next) => Promise.resolve(handler(request, response, next)).catch(next);
}

export function errorHandler(error, _request, response, _next) {
  if (error instanceof AppError) {
    return response.status(error.status).json({ code: error.code, message: error.message, details: error.details ?? null });
  }
  if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE' || error?.code === 'ER_DUP_ENTRY' || (error?.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed/i.test(error.message))) {
    return response.status(409).json({ code: 'DUPLICATE_RECORD', message: '编码或单据号已存在' });
  }
  if (error?.type === 'entity.parse.failed') return response.status(400).json({ code: 'INVALID_JSON', message: '请求内容不是有效 JSON' });
  console.error('Request failed:', error?.message ?? 'unknown error');
  return response.status(500).json({ code: 'INTERNAL_ERROR', message: '系统处理失败，请检查单据和系统日志' });
}
