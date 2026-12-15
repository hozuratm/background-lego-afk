/**
 * 统一的应用错误类型。所有可预期的失败都抛出 AppError，
 * 由 HTTP 层转换为 { code, message } 与对应的状态码。
 */
export class AppError extends Error {
  /**
   * @param {number} status HTTP 状态码
   * @param {string} code 稳定的机器可读错误码
   * @param {string} message 面向用户的中文错误信息
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code, message) => new AppError(400, code, message);
export const notFound = (code, message) => new AppError(404, code, message);
export const conflict = (code, message) => new AppError(409, code, message);
export const forbidden = (code, message) => new AppError(403, code, message);
