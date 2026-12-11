import { Component, type ReactNode } from "react";
import { AlertTriangle, Home, RefreshCw } from "lucide-react";
import { Link } from "react-router";
import { T2Button } from "~/components/ui/t2-button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "~/components/ui/card";

type Props = {
  children: ReactNode;
  fallback?: ReactNode;
  resetKey?: string;
};

type State = {
  failed: boolean;
  resetKey?: string;
};

export function PageError({ missing = false }: { missing?: boolean }) {
  return <main className="min-h-screen flex items-center justify-center p-4">
    <Card className="w-full max-w-lg glass-panel" role="alert">
      <CardHeader className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-8 text-destructive" aria-hidden="true" />
        <CardTitle className="text-2xl">{missing ? "找不到这个页面" : "页面加载失败"}</CardTitle>
        <CardDescription>{missing ? "请检查地址，或从首页继续。" : "可以刷新当前页面，或回到首页。"}</CardDescription>
      </CardHeader>
      <CardFooter className="flex flex-col sm:flex-row gap-2">
        {!missing && <T2Button variant="outline" className="w-full sm:w-auto" onClick={() => window.location.reload()}>
          <RefreshCw className="mr-2 size-4" aria-hidden="true" />刷新页面
        </T2Button>}
        <T2Button asChild className="w-full sm:w-auto">
          <Link to="/"><Home className="mr-2 size-4" aria-hidden="true" />回到首页</Link>
        </T2Button>
      </CardFooter>
    </Card>
  </main>;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = { failed: false, resetKey: this.props.resetKey };

  public static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.resetKey !== state.resetKey ? { failed: false, resetKey: props.resetKey } : null;
  }

  public static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  public componentDidCatch(error: Error) {
    if (import.meta.env.DEV) console.error(error);
    else console.error("页面渲染发生异常");
  }

  public render() {
    return this.state.failed ? (this.props.fallback ?? <PageError />) : this.props.children;
  }
}
