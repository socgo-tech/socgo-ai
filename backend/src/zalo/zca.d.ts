declare module 'zca-js' {
  export const LoginQRCallbackEventType: {
    QRCodeGenerated: number;
    QRCodeExpired: number;
    QRCodeScanned: number;
    QRCodeDeclined: number;
    GotLoginInfo: number;
  };
  export const ThreadType: {
    User: number;
    Group: number;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export class Zalo {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(options?: Record<string, any>);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    loginQR(options?: Record<string, any>, callback?: (event: any) => void | Promise<void>): Promise<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    login(credentials: Record<string, any>): Promise<any>;
  }
}
