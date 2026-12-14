import { describe, expect, it } from 'vitest';
import {
  extractCleanZaloMessageFromDraft,
  inferVietnameseSalutation,
  isInvalidZaloCampaignMessage,
  isOrganizationName,
  parseDirectoryTargetCap,
  parseZaloScheduleWindow,
  personalizeZaloMessage,
  splitZaloMessageParts,
} from '../src/zalo/personalize.js';
import { classifyIndustryGroup, detectProvinceFromText } from '../src/business/directoryEmailSync.js';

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
    const parts = splitZaloMessageParts(text, 4);
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('Tin 1');
    expect(parts[3]).toBe('Tin 4\nTin 5\nTin 6');

    // Bên trong mỗi tin vẫn giữ nguyên xuống dòng bình thường khi phân cách bằng ---
    const withNewlines = 'Chào chị Ngọc Anh,\nDòng 2 của tin 1\n---\nTin 2 riêng biệt';
    expect(splitZaloMessageParts(withNewlines)).toEqual([
      'Chào chị Ngọc Anh,\nDòng 2 của tin 1',
      'Tin 2 riêng biệt',
    ]);
  });

  it('blocks markdown header placeholders like **Tin nhắn mẫu:** from being sent', () => {
    expect(isInvalidZaloCampaignMessage('**Tin nhắn mẫu:**')).toBe(true);
    expect(isInvalidZaloCampaignMessage('Nội dung tin nhắn:')).toBe(true);
    expect(isInvalidZaloCampaignMessage('### Mẫu 1:')).toBe(true);
    expect(
      isInvalidZaloCampaignMessage(
        '1. **Nguyễn Tú Anh (+84906211302)**\n- Tin 1: Chào bạn Tú Anh!\n\n2. **Nhật Socgo (+84902286024)**\n- Tin 1: Xin chào Nhật!'
      )
    ).toBe(true);
    expect(isInvalidZaloCampaignMessage('4. **Mr Thắng (UID: 637373125542337203)**\nChào Mr Thắng!')).toBe(true);
    expect(
      isInvalidZaloCampaignMessage(
        '1. Doanh nghiệp A\nXin chào [Tên Doanh Nghiệp A],\n\n2. Doanh nghiệp B\nChào [Tên Doanh Nghiệp B],'
      )
    ).toBe(true);
    expect(isInvalidZaloCampaignMessage('Chào {ten}, tải app SocGO nhận quà liền tay nhé!')).toBe(false);
  });

  it('extracts clean multi-part Zalo message from AI Content markdown draft', () => {
    const aiDraft = [
      '**Tin nhắn mẫu:**',
      '',
      'Tin 1: Chào {ten} 😊',
      '',
      'Tin 2: Hiện SocGO đang có chương trình tải app nhận quà liền tay siêu hấp dẫn.',
      '',
      'Tin 3: Mời bạn bè cùng tải, niềm vui nhân đôi — {xung_ho} dùng thử nhé!',
      '',
      '**Lưu ý:** Giữ giãn cách 90-120s để an toàn tài khoản.',
    ].join('\n');

    const cleaned = extractCleanZaloMessageFromDraft(aiDraft);
    expect(cleaned).not.toContain('Tin nhắn mẫu');
    expect(cleaned).not.toContain('Lưu ý');
    expect(splitZaloMessageParts(cleaned)).toEqual([
      'Chào {ten} 😊',
      'Hiện SocGO đang có chương trình tải app nhận quà liền tay siêu hấp dẫn.',
      'Mời bạn bè cùng tải, niềm vui nhân đôi — {xung_ho} dùng thử nhé!',
    ]);
  });

  it('parses directory target caps including 250 danh bạ / công ty / đến 250 danh bạ', () => {
    expect(parseDirectoryTargetCap('len chien dich nhan tin ban be, danh ba cac cty bat dong san tai ha noi, chon 250 danh ba')).toBe(250);
    expect(parseDirectoryTargetCap('gui tin nhan den 250 danh ba bat dong san')).toBe(250);
    expect(parseDirectoryTargetCap('gui 120 cong ty van tai')).toBe(120);
    expect(parseDirectoryTargetCap('lay tat ca danh ba bat dong san')).toBe(0);
  });

  it('returns null province for nationwide prompts instead of echoing the prompt text as province', () => {
    const promptWithoutProvince =
      'chay chien dich nhan tin zalo gui tin nhan den 50 nguoi da soan. noi dung tin nhan da soan va danh sach 50 nguoi trong danh ba cong ty lu hanh, du lich de khach hang phan hoi ngay.';
    expect(classifyIndustryGroup(promptWithoutProvince, '', '')).toBe('Du lịch & Khách sạn');
    expect(detectProvinceFromText(promptWithoutProvince)).toBeNull();
    expect(parseDirectoryTargetCap(promptWithoutProvince)).toBe(50);

    expect(detectProvinceFromText('danh ba cac cty bat dong san tai ha noi')?.province).toBe('Hà Nội');
    expect(detectProvinceFromText('gui tin cho doi tac du lich o TP.HCM')?.province).toBe('TP. Hồ Chí Minh');
    expect(detectProvinceFromText('gui tin cho doi tac toan quoc tai ha noi')).toBeNull();
  });

  it('uses real Zalo profile gender, keeps compound names like Ngọc Anh / Ngo Anh, and replaces [Tên Doanh Nghiệp]', () => {
    const tpl =
      'Chào [Tên Doanh Nghiệp],\n\nChúng tôi rất vui được kết nối với {xung_ho}! SocGO xin giới thiệu dịch vụ hỗ trợ phát triển doanh nghiệp du lịch của {xung_ho}.';

    expect(personalizeZaloMessage(tpl, 'Ngọc Anh', { gender: 1, organizationName: 'Du Lịch ABC' })).toBe(
      'Chào chị Ngọc Anh,\n\nChúng tôi rất vui được kết nối với chị! SocGO xin giới thiệu dịch vụ hỗ trợ phát triển doanh nghiệp du lịch của chị.'
    );

    expect(personalizeZaloMessage(tpl, 'Ngo Anh', { gender: 1 })).toBe(
      'Chào chị Ngo Anh,\n\nChúng tôi rất vui được kết nối với chị! SocGO xin giới thiệu dịch vụ hỗ trợ phát triển doanh nghiệp du lịch của chị.'
    );

    expect(personalizeZaloMessage('Chào {ten}, {xung_ho} rảnh không?', 'Nguyễn Thị Ngọc Anh')).toBe(
      'Chào chị Ngọc Anh, chị rảnh không?'
    );

    expect(personalizeZaloMessage('Chào [Tên Khách Hàng], [Anh/Chị] xem nhé!', 'Tuấn Anh', { gender: 0 })).toBe(
      'Chào anh Tuấn Anh, anh xem nhé!'
    );

    expect(
      personalizeZaloMessage('Chào [Tên Doanh Nghiệp A], bên {ten_don_vi} quan tâm không?', 'Ngọc Anh', {
        gender: 1,
        organizationName: 'Khu Công Nghiệp Đông Mai',
      })
    ).toBe('Chào chị Ngọc Anh, bên Khu Công Nghiệp Đông Mai quan tâm không?');

    expect(
      personalizeZaloMessage('Chào [Tên Doanh Nghiệp], bên {ten_don_vi} quan tâm không?', 'Khu Công Nghiệp Đông Mai')
    ).toBe('Chào anh/chị, bên Khu Công Nghiệp Đông Mai quan tâm không?');
  });

  it('parses custom schedule windows from Director prompts (e.g. hạn 23h hôm nay, 11h tối, 06:00-23:30)', () => {
    expect(
      parseZaloScheduleWindow(
        'chạy chiến dịch zalo cho Hải SocGo, hạn 23h hôm nay, nhắn tin danh bạ Ngành Du lịch.'
      )
    ).toEqual({ startTime: '07:00', endTime: '23:00' });

    expect(parseZaloScheduleWindow('chạy đến 23h30 nhé')).toEqual({ startTime: '07:00', endTime: '23:30' });
    expect(parseZaloScheduleWindow('chạy tới 11h tối')).toEqual({ startTime: '07:00', endTime: '23:00' });
    expect(parseZaloScheduleWindow('từ 6h đến 22h30')).toEqual({ startTime: '06:00', endTime: '22:30' });
    expect(parseZaloScheduleWindow('nhắn tin danh bạ bất động sản')).toEqual({
      startTime: '07:00',
      endTime: '21:00',
    });
  });

  it('handles reversed Western-order Vietnamese names (Tuyết Vũ -> chị Tuyết), harmonizes bạn -> chị, and strips quotes/labels', () => {
    const rawFromAi = [
      '"Xin chào {ten}! 🌟 Chúc bạn một ngày làm việc hiệu quả và tràn đầy năng lượng. Rất mong được kết nối và hợp tác cùng bạn trong thời gian tới! 😊 "',
      '---',
      'Chúc ngủ ngon',
      '"Chúc bạn ngủ ngon, {ten}! 🌙 Hy vọng bạn có những giấc mơ đẹp và mời bạn bè cùng trải nghiệm nhé! 🌼 "',
    ].join('\n');

    const rendered = personalizeZaloMessage(rawFromAi, 'Tuyết Vũ', { gender: 1 });
    const parts = splitZaloMessageParts(rendered);

    expect(parts).toEqual([
      'Xin chào chị Tuyết! 🌟 Chúc chị một ngày làm việc hiệu quả và tràn đầy năng lượng. Rất mong được kết nối và hợp tác cùng chị trong thời gian tới! 😊',
      'Chúc chị ngủ ngon, chị Tuyết! 🌙 Hy vọng chị có những giấc mơ đẹp và mời bạn bè cùng trải nghiệm nhé! 🌼',
    ]);

    expect(personalizeZaloMessage('Chào {ten}, rất vui được kết bạn với bạn!', 'Hùng Nguyễn')).toBe(
      'Chào anh Hùng, rất vui được kết bạn với anh!'
    );
    expect(personalizeZaloMessage('Chào {ten}, chúc bạn vui vẻ!', 'Lan Trần')).toBe(
      'Chào chị Lan, chúc chị vui vẻ!'
    );
  });
});
