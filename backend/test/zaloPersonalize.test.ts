import { describe, expect, it } from 'vitest';
import {
  inferVietnameseSalutation,
  isOrganizationName,
  personalizeZaloMessage,
  splitZaloMessageParts,
} from '../src/zalo/personalize.js';

describe('Zalo personalization & multi-message splitting', () => {
  it('treats real-estate & business directory names as organizations instead of guessing personal gender', () => {
    const orgNames = [
      'Khu Công Nghiệp Đông Mai',
      'Green Homes',
      'Công Ty TNHH Berryland Việt Nam',
      'Thebookland - Nhà sách Tiếng Anh Online',
      'Căn Hộ Biên Hòa Universe Complex CĐT Hưng Thịnh',
      'Cụm Công Nghiệp Thống Nhất',
      'Công Ty Quản Lý Bất Động Sản Independent (IPS) - BQL LAVILA',
    ];

    for (const name of orgNames) {
      expect(isOrganizationName(name), `Expected org: ${name}`).toBe(true);
      const sal = inferVietnameseSalutation(name);
      expect(sal.isOrganization).toBe(true);
      expect(sal.pronoun).toBe('anh/chị');
      expect(sal.shortName).toBe('anh/chị');

      const msg = personalizeZaloMessage(
        'Chào {ten}, SocGO đang tuyển tài xế đối tác, {xung_ho} có muốn nhận thông tin đăng ký không ạ?',
        name
      );
      expect(msg).toBe(
        'Chào anh/chị, SocGO đang tuyển tài xế đối tác, anh/chị có muốn nhận thông tin đăng ký không ạ?'
      );
    }
  });

  it('supports {ten_don_vi} for business names', () => {
    const msg = personalizeZaloMessage(
      'Chào {xung_ho} bên {ten_don_vi}, bên em gửi thông tin hợp tác nhé.',
      'Khu Công Nghiệp Đông Mai'
    );
    expect(msg).toBe('Chào anh/chị bên Khu Công Nghiệp Đông Mai, bên em gửi thông tin hợp tác nhé.');
  });

  it('personalizes Vietnamese personal names accurately', () => {
    expect(
      personalizeZaloMessage('Chào {ten}, {xung_ho} khỏe không?', 'Nguyễn Văn Hùng')
    ).toBe('Chào anh Hùng, anh khỏe không?');

    expect(
      personalizeZaloMessage('Chào {ten}, {xung_ho} khỏe không?', 'Trần Thị Mai')
    ).toBe('Chào chị Mai, chị khỏe không?');

    expect(
      personalizeZaloMessage('Chào {ten}, {xung_ho} khỏe không?', 'Lê Hồng Vân')
    ).toBe('Chào chị Vân, chị khỏe không?');

    expect(
      personalizeZaloMessage('Chào {ten}, {xung_ho} khỏe không?', 'Anh Tuấn')
    ).toBe('Chào anh Tuấn, anh khỏe không?');

    expect(
      personalizeZaloMessage('Chào {ten}, {xung_ho} khỏe không?', 'Chị Lan')
    ).toBe('Chào chị Lan, chị khỏe không?');
  });

  it('preserves newlines during personalization and splits into 2–3 short messages', () => {
    const template =
      'Chào {ten}\n\nBên em là SocGO, đang tuyển đối tác tài xế.\n\n{xung_ho} có muốn nhận thông tin không ạ?';
    const personalized = personalizeZaloMessage(template, 'Khu Công Nghiệp Đông Mai');
    const parts = splitZaloMessageParts(personalized);

    expect(parts).toEqual([
      'Chào anh/chị',
      'Bên em là SocGO, đang tuyển đối tác tài xế.',
      'anh/chị có muốn nhận thông tin không ạ?',
    ]);
  });

  it('also splits messages separated by --- delimiter and caps at maxParts', () => {
    const text = 'Tin 1\n---\nTin 2\n---\nTin 3\n---\nTin 4\n---\nTin 5\n---\nTin 6';
    const parts = splitZaloMessageParts(text, 5);
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('Tin 1');
    expect(parts[4]).toBe('Tin 5\nTin 6');
  });
});
