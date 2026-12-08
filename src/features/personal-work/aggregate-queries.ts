"use client";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRepositories } from "@/data/provider";
import { useAccount } from "@/features/auth/account-provider";
import { ApiHttpError } from "@/api/errors";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { RequestInitFor } from "@/api/client";
import type { WorkQuery } from "./aggregate-model";

function purgeDenied(client:QueryClient,actor:string,error:unknown){
  if(error instanceof ApiHttpError&&[401,403,404].includes(error.status)){
    for(const query of client.getQueryCache().findAll({queryKey:["unified-personal",actor]}))query.setState({data:undefined,error,status:"error"});
  }
}

export function useUnifiedWork(filters: Omit<WorkQuery,"cursor">, enabled=true) {
  const {personalGap:api}=useRepositories();const actor=useAccount()?.session.user.id??"session";const client=useQueryClient();const query={...filters,timezone:getPlannerTimeZone()};
  return useInfiniteQuery({queryKey:["unified-personal",actor,"work",query],enabled:!!api&&enabled,initialPageParam:undefined as string|undefined,queryFn:async({pageParam,signal})=>{
    try{return await api!.work.getAggregate({query:{...query,cursor:pageParam},signal});}
    catch(error){purgeDenied(client,actor,error);throw error;}
  },getNextPageParam:p=>p.nextCursor??undefined,retry:false,staleTime:0,gcTime:0,refetchOnWindowFocus:"always",refetchInterval:30000});
}
export function useUnifiedCalendar(filters: NonNullable<RequestInitFor<"/api/v1/me/calendar/aggregate","get">["query"]>,enabled=true) {
  const {personalGap:api}=useRepositories();const actor=useAccount()?.session.user.id??"session";const client=useQueryClient();
  return useInfiniteQuery({queryKey:["unified-personal",actor,"calendar",filters],enabled:!!api&&enabled,initialPageParam:undefined as string|undefined,queryFn:async({signal,pageParam})=>{try{return await api!.sharedCalendar.getAggregate({query:{...filters,cursor:pageParam},signal});}catch(error){purgeDenied(client,actor,error);throw error;}},getNextPageParam:p=>p.nextCursor??undefined,retry:false,staleTime:0,gcTime:0,refetchOnWindowFocus:"always",refetchInterval:30000});
}
export function useUnifiedWorkload(from:string,to:string,enabled=true) {
  const {personalGap:api}=useRepositories();const actor=useAccount()?.session.user.id??"session";const timezone=getPlannerTimeZone();
  return useQuery({queryKey:["unified-personal",actor,"workload",from,to,timezone],enabled:!!api&&enabled,queryFn:({signal})=>api!.work.getWorkload({query:{from,to,timezone},signal}),retry:false,staleTime:0,gcTime:0,refetchOnWindowFocus:"always",refetchInterval:30000});
}
