import { useState, type ComponentProps } from "react";
import { ChatPane, ChatWorkspace } from "../components/ChatWorkspace";

type Props = Omit<ComponentProps<typeof ChatWorkspace>, "active" | "children" | "channel" | "onSelect"> & { initial?: number };

export function TestChatWorkspace({ initial, ...props }: Props) {
  const [channel, select] = useState(initial);
  return (
    <ChatWorkspace key={props.username} {...props} active channel={channel} onSelect={select}>
      <ChatPane part="list" />
      <ChatPane part="room" />
    </ChatWorkspace>
  );
}
