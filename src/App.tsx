import { Button, Card, Flex, Space, Typography } from 'antd'

const { Title, Paragraph, Text } = Typography

function App() {
  return (
    <div className="flex min-h-svh items-center justify-center px-4 py-10">
      <Card className="w-full max-w-2xl shadow-sm" styles={{ body: { padding: 32 } }}>
        <Flex vertical align="center" gap={8} className="mb-8 text-center">
          <Text type="secondary" className="tracking-wide uppercase">
            White Model Review Tool
          </Text>
          <Title level={2} className="!mb-0">
            Hello world!
          </Title>
          <Paragraph type="secondary" className="!mb-0 max-w-md">
            React + Ant Design + Tailwind 脚手架已就绪，可在此继续搭建白模审片流程。
          </Paragraph>
        </Flex>

        <Flex justify="center">
          <Space size="middle" wrap className="justify-center">
            <Button type="primary">Primary</Button>
            <Button>Default</Button>
            <Button type="dashed">Dashed</Button>
            <Button type="text">Text</Button>
            <Button type="link">Link</Button>
          </Space>
        </Flex>
      </Card>
    </div>
  )
}

export default App
