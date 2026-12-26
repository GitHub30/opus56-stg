import type { PageMessages } from '../en/page.ts';

export const page: PageMessages = {
  meta: {
    title: 'KurokoRec: quay màn hình và tạo GIF vừa khít giới hạn tải lên',
    description:
      'Quay màn hình ngay trong trình duyệt, cắt, xén, làm mờ rồi xuất GIF hoặc MP4 vừa dưới giới hạn của GitHub hay Qiita. Ứng dụng tự cắt chính nó khỏi video. Miễn phí, không cần tải lên.',
    imageAlt: 'KurokoRec, trình quay màn hình không bao giờ lọt vào khung hình',
  },
  a11y: {
    skip: 'Chuyển đến nội dung',
    home: 'Trang chủ KurokoRec',
    language: 'Ngôn ngữ',
    theme: 'Chuyển giao diện sáng hoặc tối',
    fullscreen: 'Toàn màn hình',
    close: 'Đóng',
  },
  hero: {
    title: 'Trình quay màn\u00a0hình không lọt vào khung\u00a0hình',
    lead:
      'Quay màn hình trong trình duyệt, chỉnh sửa cho gọn, rồi xuất GIF hoặc video vừa dưới giới hạn tải lên. KurokoRec tự cắt mình khỏi đoạn quay, và không có gì rời khỏi thiết bị của bạn trừ khi bạn nhờ AI giúp.',
  },
  start: {
    title: 'Bắt đầu',
    screen: 'Quay màn hình',
    screenHint: 'Một thẻ, một cửa sổ hoặc toàn màn hình',
    noScreen: 'Điện thoại và máy tính bảng không cho trang web quay màn hình. Hãy quay bằng tính năng có sẵn của thiết bị rồi mở tệp ở đây.',
    open: 'Mở tệp',
    openHint: 'Video, GIF hoặc hình ảnh',
    camera: 'Máy ảnh',
    board: 'Bảng trắng',
    drop: 'Bạn cũng có thể thả tệp vào bất kỳ đâu trên trang hoặc dán tệp.',
    dropNow: 'Thả để mở',
    systemAudio: 'Âm thanh hệ thống',
    microphone: 'Micrô',
    frameRate: 'Tốc độ khung hình',
    resume: 'Tiếp tục phần đang làm',
    resumeWhen: (name, when) => `${name}, sửa ${when}`,
    discard: 'Bỏ',
  },
  demo: {
    cut: 'Tự động cắt',
    kept: 'Phần được giữ lại',
  },
  hides: {
    title: 'Quay xong là biến mất',
    body: [
      'Trong kịch kabuki, kuroko là người phụ việc mặc đồ đen mà khán giả ngầm coi như không có mặt. KurokoRec làm việc theo cách đó.',
      'Khi bạn quay, trang của ứng dụng biến thành tấm màn sân khấu kẻ sọc. Trình quay tìm tấm màn ấy trong hình và cắt mọi khoảnh khắc nó xuất hiện, nên bạn không phải tự xén đầu và cuối.',
    ],
    points: [
      'Đoạn cắt chỉ được đánh dấu. Một cú nhấp là khôi phục được.',
      'Nếu cửa sổ KurokoRec luôn hiện trên màn hình, vùng đó được che lại thay vì cắt bỏ thời gian.',
      'Khi quay một thẻ hoặc cửa sổ khác, ứng dụng vốn không có trong hình. Khoảng chờ lúc bạn quay lại nhấn Dừng cũng được xén giúp.',
    ],
  },
  limits: {
    title: 'Dùng hết giới hạn tải lên, không bao giờ vượt quá',
    body: 'Chỉ cần chọn nơi đăng. KurokoRec điều chỉnh chất lượng, tốc độ khung hình và kích thước hình, cân tệp thật sau mỗi lần thử, rồi giữ lại kết quả đẹp nhất còn vừa giới hạn.',
    service: 'Dịch vụ',
    image: 'GIF và hình ảnh',
    video: 'Video',
    none: 'Không hỗ trợ',
    source: 'Nguồn',
    checked: (date) => `Đã kiểm tra ngày ${date} trên trang chính thức của từng dịch vụ, áp dụng cho tài khoản miễn phí.`,
    github: 'GitHub nhận video đến 100 MB trong kho lưu trữ thuộc gói trả phí.',
  },
  edit: {
    title: 'Mọi thứ cần có giữa lúc quay và lúc đăng',
    items: [
      ['Cắt và xén', 'Tách, xóa, đổi tốc độ và khôi phục trên một dòng thời gian. Bản gốc không bao giờ bị thay đổi.'],
      ['Cắt khung và xoay', 'Tỷ lệ tự do hoặc cố định, lật hình và kích thước chính xác từng pixel.'],
      ['Che thông tin riêng tư', 'Khảm ô, làm mờ hoặc tô kín, cho cả đoạn hay chỉ vài giây. Có thể bám theo chỗ cần che khi trang cuộn.'],
      ['Chỉ ra điểm quan trọng', 'Chữ, mũi tên, khung và đèn rọi hiện đúng lúc bạn muốn.'],
      ['Bỏ qua đoạn nhàm chán', 'Tìm những đoạn không có gì chuyển động, rồi xóa hoặc phát nhanh hơn.'],
      ['Đổi ý thoải mái', 'Hoàn tác được mọi thao tác. Dự án gần nhất được giữ trong trình duyệt này.'],
    ],
  },
  steps: {
    title: 'Cách tạo GIF từ màn hình',
    items: [
      ['Nhấn Quay màn hình', 'Chọn một thẻ, một cửa sổ hoặc toàn màn hình. Âm thanh là tùy chọn.'],
      ['Thực hiện thao tác bạn muốn cho xem', 'Quay lại và nhấn Dừng. Những phần có KurokoRec đã được cắt sẵn.'],
      ['Chỉnh cho gọn', 'Xén, cắt khung và che thông tin riêng tư.'],
      ['Chọn nơi đăng', 'Chọn GitHub, Qiita, Zenn, X, Discord, Notion hoặc số MB tùy ý, rồi lưu thẳng vào thư mục.'],
    ],
  },
  ai: {
    title: 'AI chỉ giúp khi bạn cần',
    body: 'Gemini có thể lo phần việc tỉ mỉ. Nó không chạy cho đến khi bạn dùng.',
    items: [
      ['Tìm thứ cần che', 'Che địa chỉ email, khóa, tên và khuôn mặt, kể cả khi chúng di chuyển. Riêng tính năng này cần khóa của bạn.'],
      ['Chỉnh sửa bằng lời', '“Cắt đoạn không có gì xảy ra và làm thành hình vuông” trở thành các chỉnh sửa có thể hoàn tác.'],
      ['Viết giúp bạn', 'Phụ đề từng bước, tiêu đề, tên tệp, tóm tắt và văn bản thay thế cho bài đăng.'],
    ],
    note:
      'Không cần khóa: ứng dụng dùng Gemini 3.5 Flash Lite qua máy chủ trung gian miễn phí. Bạn cũng có thể dùng GEMINI_API_KEY của mình, khóa chỉ nằm trong trình duyệt. Trước khi gửi, bạn thấy chính xác những ảnh tĩnh sẽ được gửi đến Google. Ở chế độ miễn phí, Google có thể dùng chúng để cải thiện sản phẩm. Chế độ này không dùng được ở Khu vực Kinh tế châu Âu, Thụy Sĩ và Vương quốc Anh. Tính năng AI dành cho người từ 18 tuổi trở lên.',
  },
  compare: {
    title: 'KurokoRec hay ScreenToGif?',
    body: 'ScreenToGif là ứng dụng quay và chỉnh sửa miễn phí rất tốt cho Windows. Khác biệt nằm ở đây.',
    rows: [
      ['Chạy trên', 'Trình duyệt trên Windows, macOS, Linux và ChromeOS. Điện thoại và máy tính bảng có thể chỉnh sửa.', 'Windows'],
      ['Cài đặt', 'Không cần. Có thể thêm như một ứng dụng.', 'Bản cài đặt hoặc bản di động'],
      ['Quay được', 'Thẻ, cửa sổ, toàn màn hình, máy ảnh, bảng trắng', 'Vùng bất kỳ trên màn hình, webcam, bảng vẽ'],
      ['Dung lượng tệp', 'Đặt giới hạn MB, ứng dụng tìm chất lượng tốt nhất còn vừa', 'Tự chỉnh tùy chọn bộ mã hóa'],
      ['Chỉnh sửa', 'Trên dòng thời gian, theo khoảng thời gian', 'Từng khung hình'],
      ['Hiện phím bấm', 'Trang web không làm được', 'Có'],
    ],
    advice:
      'Chọn ScreenToGif để sửa từng khung hình trên Windows hoặc hiện phím bấm. Chọn KurokoRec để có đoạn phim vừa giới hạn dung lượng từ bất kỳ máy tính nào mà không phải cài đặt.',
  },
  faq: {
    title: 'Câu hỏi thường gặp',
    items: [
      ['KurokoRec có xuất hiện trong bản quay không?',
        'Không. Trình quay nhận ra trang của chính nó trong hình và tự động cắt những khoảnh khắc đó. Nếu cửa sổ luôn hiện, vùng đó sẽ được che. Cả hai đều hoàn tác được.'],
      ['Bản quay của tôi có bị tải lên không?',
        'Không. Việc quay, chỉnh sửa và mã hóa đều chạy trong trình duyệt. Chỉ tính năng AI mới gửi dữ liệu: những ảnh tĩnh hiển thị ở bước xác nhận được gửi đến Gemini API của Google; ở chế độ miễn phí, chúng đi qua một máy chủ trung gian không lưu lại gì.'],
      ['GIF trên GitHub được tối đa bao nhiêu MB?',
        '10 MB. Video trong kho lưu trữ gói miễn phí cũng là 10 MB, và 100 MB với gói trả phí. Thiết lập GitHub giữ tệp ngay dưới 10 MB.'],
      ['Ảnh trên Qiita được tối đa bao nhiêu MB?',
        '10 MB mỗi tệp và tổng cộng 100 MB mỗi tháng. Qiita không nhận video, vì vậy hãy dùng GIF hoặc WebP.'],
      ['Nên dùng GIF hay MP4?',
        'Dùng MP4 ở nơi phát được video: cùng nội dung nhưng nhỏ hơn nhiều lần và giữ nguyên màu. Dùng GIF ở nơi chỉ nhận ảnh, hoặc khi cần tự lặp lại.'],
      ['Trình duyệt nào dùng được?',
        'Quay được trên phiên bản mới của Chrome, Edge, Firefox và Safari trên máy tính. Chrome và Edge còn lưu thẳng vào thư mục bạn chọn. Trên điện thoại và máy tính bảng, bạn có thể mở và sửa tệp có sẵn.'],
      ['Vì sao xuất tệp nhanh?',
        'Phần xử lý điểm ảnh chạy bằng WebAssembly viết bằng Rust và được chia cho nhiều Web Worker. Ở nơi nhanh hơn, WebGPU giao việc vẽ cho card đồ họa.'],
      ['Có dùng ngoại tuyến được không?',
        'Có. Sau lần truy cập đầu tiên, mọi thứ trừ tính năng AI đều chạy không cần mạng. Bạn có thể cài như ứng dụng để mở toàn màn hình.'],
      ['Khóa Gemini API của tôi được lưu ở đâu?',
        'Trong trình duyệt của bạn, và bị xóa khi đóng thẻ trừ khi bạn chọn ghi nhớ. Khóa chỉ được gửi đến API của Google.'],
    ],
  },
  footer: {
    source: 'Mã nguồn',
    report: 'Báo lỗi',
    llms: 'Tóm tắt cho trợ lý AI',
    made: 'Mọi xử lý đều diễn ra trong trình duyệt của bạn.',
  },
  app: {
    loading: 'Đang mở…',
    loadFailed: 'Không tải được một phần của ứng dụng. Hãy kiểm tra kết nối rồi thử lại.',
    updated: 'Đã có phiên bản mới.',
    reload: 'Tải lại',
    install: 'Cài ứng dụng',
  },
};
