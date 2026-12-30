from ashboard.models import FlowValues


def market_flow(net: float) -> FlowValues:
    """用一笔大单和等额反向小单生成五档净额。"""
    return FlowValues(
        main_net=net, large_net=net, super_large_net=0, medium_net=0, small_net=-net
    )
